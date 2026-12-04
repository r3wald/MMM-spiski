/**
 * One Spiski account on the mirror: pulls its lists, decrypts them and keeps
 * them current through polling and live updates. Read-only: it never pushes.
 */
const crypto = require("node:crypto")
const { ApiError, NetworkError, SpiskiApi } = require("./api")
const spiski = require("./crypto")
const { createSseParser } = require("./sse")

const MIN_UPDATE_INTERVAL = 10
const DEFAULT_UPDATE_INTERVAL = 300
const MAX_PAGES = 100
const LIVE_BACKOFF_MIN = 2000
const LIVE_BACKOFF_MAX = 300000
const LIVE_DEBOUNCE = 300

const SILENT_LOG = { info() {}, warn() {}, error() {} }

/** A problem with the account that retrying the same request does not fix. */
class SessionError extends Error {
  constructor(status) {
    super(`Spiski account unusable: ${status}`)
    this.name = "SessionError"
    this.status = status
  }
}

function bySortOrder(a, b) {
  return a.sortOrder - b.sortOrder || String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id)
}

class AccountSession {
  /**
   * `accountCode` may be invalid: the session then stays in status
   * "invalid-code" instead of throwing, so the mirror can show it.
   */
  constructor({ accountCode, apiUrl, updateInterval, live = true, fetch = globalThis.fetch, log = SILENT_LOG, onUpdate = () => {} }) {
    this.log = log
    this.onUpdate = onUpdate
    this.fetch = fetch
    this.live = live
    this.clientId = crypto.randomUUID()
    this.lists = new Map()
    this.items = new Map()
    this.cursor = 0
    this.status = "loading"
    this.lastSync = null
    this.verified = false
    this.running = false
    this.setUpdateInterval(updateInterval)

    try {
      const { accountId, key } = spiski.parseAccountCode(accountCode)
      this.accountId = accountId
      this.accountKey = key
      this.api = new SpiskiApi({ apiUrl, accountId, fetch })
    } catch (error) {
      this.api = null
      this.status = error instanceof spiski.AccountCodeError ? "invalid-code" : "invalid-url"
      this.log.error(`${error.message}`)
    }
  }

  setUpdateInterval(seconds) {
    const value = Number(seconds)
    this.updateInterval = Math.max(MIN_UPDATE_INTERVAL, Number.isFinite(value) && value > 0 ? value : DEFAULT_UPDATE_INTERVAL)
  }

  /** Starts polling and, after the first successful sync, live updates. */
  start() {
    if (this.running || !this.api) return
    this.running = true
    this.poll()
  }

  stop() {
    this.running = false
    clearTimeout(this.pollTimer)
    clearTimeout(this.debounceTimer)
    this.liveAbort?.abort()
    this.wake?.()
  }

  async poll() {
    const retryAfter = await this.refresh()
    if (!this.running) return
    const seconds = Math.max(this.updateInterval, retryAfter ?? 0)
    this.pollTimer = setTimeout(() => this.poll(), seconds * 1000)
  }

  /**
   * Syncs once and reports the result through `onUpdate`. Concurrent calls
   * share one run; a call during a run triggers exactly one more afterwards.
   * Resolves with the seconds the server asked to wait, or null.
   */
  refresh() {
    if (!this.api) return Promise.resolve(null)
    if (this.refreshing) {
      this.again = true
      return this.refreshing
    }
    this.refreshing = (async () => {
      let retryAfter = null
      do {
        this.again = false
        retryAfter = await this.refreshOnce()
      } while (this.again && retryAfter === null && this.status === "ok")
      return retryAfter
    })().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  async refreshOnce() {
    let retryAfter = null
    try {
      if (!this.verified) await this.verify()
      await this.pull()
      this.status = "ok"
      this.lastSync = Date.now()
      if (this.running && this.live && !this.liveRunning) this.runLive()
    } catch (error) {
      this.status = this.classify(error)
      retryAfter = error instanceof ApiError ? error.retryAfter : null
      this.log.warn(`Sync failed: ${error.message}`)
    }
    this.onUpdate(this.snapshot())
    return retryAfter
  }

  classify(error) {
    if (error instanceof SessionError) return error.status
    if (error instanceof NetworkError) return "network"
    if (error instanceof ApiError) {
      // Encryption got reset or is being changed by another device.
      if (error.status === 409) this.verified = false
      return error.status === 426 ? "upgrade-required" : "server"
    }
    this.log.error(error.stack ?? String(error))
    return "server"
  }

  /** A wrong or outdated account code shows here, before any row is read. */
  async verify() {
    const status = await this.api.encryptionStatus()
    if (status.state !== "encrypted") throw new SessionError("not-encrypted")
    if (typeof status.keyCheck !== "string" || !spiski.verifyKeyCheck(this.accountKey, this.accountId, status.keyCheck)) {
      throw new SessionError("key-mismatch")
    }
    this.verified = true
  }

  async pull() {
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await this.api.sync({ since: this.cursor, clientId: this.clientId })
      if (response.fullResync) {
        // Our cursor was ahead of the server (account reset): everything
        // arrives again from zero, and what does not arrive no longer exists.
        this.lists.clear()
        this.items.clear()
      }
      for (const row of response.changes?.lists ?? []) this.applyList(row)
      for (const row of response.changes?.items ?? []) this.items.set(row.id, row)
      for (const listId of response.revokedLists ?? []) this.revokeList(listId)
      this.cursor = response.serverCursor
      if (!response.hasMore) return
    }
    throw new Error("Sync did not finish: the server keeps reporting more rows")
  }

  applyList(row) {
    const entry = {
      id: row.id,
      color: row.color,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      deletedAt: row.deletedAt ?? null,
      role: row.role ?? null,
      permissions: row.permissions ?? null,
      // The list key never changes, so an earlier one stays valid.
      key: this.lists.get(row.id)?.key ?? null,
      name: null,
      unreadable: false,
    }
    if (typeof row.enc === "string") {
      try {
        if (typeof row.wrappedKey === "string") entry.key = spiski.unwrapListKey(this.accountKey, row.id, row.wrappedKey)
        if (!entry.key) throw new spiski.DecryptionError("List key missing")
        entry.name = spiski.decryptList(entry.key, row.id, row.enc).name
      } catch (error) {
        if (!(error instanceof spiski.DecryptionError)) throw error
        entry.unreadable = true
        this.log.warn(`List ${row.id} is not readable: ${error.message}`)
      }
    } else {
      entry.name = typeof row.name === "string" ? row.name : null
      entry.unreadable = entry.name === null
    }
    this.lists.set(row.id, entry)
  }

  revokeList(listId) {
    this.lists.delete(listId)
    for (const [id, item] of this.items) {
      if (item.listId === listId) this.items.delete(id)
    }
  }

  /** Decrypted content of an item row, cached until the row or key changes. */
  contentOf(row, list) {
    const cache = row.cache
    if (cache && cache.key === list.key) return cache.content
    let content = null
    if (typeof row.enc === "string") {
      if (list.key) {
        try {
          content = spiski.decryptItem(list.key, row.listId, row.id, row.enc)
        } catch (error) {
          if (!(error instanceof spiski.DecryptionError)) throw error
          this.log.warn(`Item ${row.id} is not readable: ${error.message}`)
        }
      }
    } else if (typeof row.name === "string") {
      content = { name: row.name, quantity: row.quantity ?? null, unit: row.unit ?? null, note: row.note ?? null }
    }
    Object.defineProperty(row, "cache", { value: { key: list.key, content }, writable: true, enumerable: false })
    return content
  }

  /** What the mirror shows: plain data without keys or ciphertext. */
  snapshot() {
    const byList = new Map()
    for (const row of this.items.values()) {
      if (row.deletedAt) continue
      if (!byList.has(row.listId)) byList.set(row.listId, [])
      byList.get(row.listId).push(row)
    }

    const lists = [...this.lists.values()]
      .filter(list => !list.deletedAt)
      .sort(bySortOrder)
      .map(list => ({
        id: list.id,
        name: list.name,
        color: list.color,
        unreadable: list.unreadable,
        role: list.role,
        permissions: list.permissions,
        items: (byList.get(list.id) ?? []).sort(bySortOrder).map((row) => {
          const content = this.contentOf(row, list)
          return {
            id: row.id,
            name: content?.name ?? null,
            quantity: content?.quantity ?? null,
            unit: content?.unit ?? null,
            note: content?.note ?? null,
            unreadable: content === null,
            // "Moved to the follow-up list" counts as dealt with, like a check mark.
            done: Boolean(row.isChecked) || row.movedAt != null,
          }
        }),
      }))

    return { status: this.status, lastSync: this.lastSync, lists }
  }

  // --- Live updates (Mercure, Server-Sent Events) ---------------------------
  // A message only means "something changed"; the sync stays the single source.

  async runLive() {
    this.liveRunning = true
    let backoff = LIVE_BACKOFF_MIN
    while (this.running) {
      let renew = false
      let timer
      try {
        const subscription = await this.api.live()
        const url = new URL(subscription.hub, `${this.api.apiUrl}/`)
        url.searchParams.set("match", subscription.topic)

        const abort = new AbortController()
        this.liveAbort = abort
        // The token lasts an hour: reconnect with a fresh one shortly before.
        const lifetime = Date.parse(subscription.expiresAt) - Date.now() - 60000
        timer = setTimeout(() => {
          renew = true
          abort.abort()
        }, Math.min(Math.max(Number.isFinite(lifetime) ? lifetime : 0, 10000), 3600000))

        const response = await this.fetch(url, {
          headers: { Accept: "text/event-stream", Authorization: `Bearer ${subscription.token}` },
          signal: abort.signal,
        })
        if (!response.ok || !response.body) throw new Error(`hub answered ${response.status}`)

        backoff = LIVE_BACKOFF_MIN
        // Catch up on whatever happened while not connected.
        this.refresh()
        const parser = createSseParser(() => this.refreshSoon())
        const decoder = new TextDecoder()
        for await (const chunk of response.body) parser.feed(decoder.decode(chunk, { stream: true }))
        this.log.info("Live connection closed by the server")
      } catch (error) {
        if (this.running && !renew) this.log.warn(`Live connection lost: ${error.message}`)
      } finally {
        clearTimeout(timer)
      }
      if (!this.running) break
      if (renew) continue
      await new Promise((resolve) => {
        const sleep = setTimeout(resolve, backoff)
        // stop() must not leave a timer behind that keeps the process alive.
        this.wake = () => {
          clearTimeout(sleep)
          resolve()
        }
      })
      backoff = Math.min(backoff * 2, LIVE_BACKOFF_MAX)
    }
    this.liveRunning = false
  }

  refreshSoon() {
    clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => this.refresh(), LIVE_DEBOUNCE)
  }
}

module.exports = { AccountSession, SessionError, MIN_UPDATE_INTERVAL, DEFAULT_UPDATE_INTERVAL }
