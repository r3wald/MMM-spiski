const assert = require("node:assert/strict")
const { test } = require("node:test")
const spiski = require("../lib/crypto")
const { AccountSession } = require("../lib/session")
const { createSseParser } = require("../lib/sse")

const ACCOUNT_ID = "6f1c1a4e-0b1e-4f6a-9a53-3f3b7c1d2e90"
const ACCOUNT_KEY = Buffer.alloc(32, 7)
const ACCOUNT_CODE = spiski.encodeAccountCode(ACCOUNT_ID, ACCOUNT_KEY)
const LIST_A = "2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a01"
const LIST_B = "2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a02"
const KEY_A = Buffer.alloc(32, 1)
const KEY_B = Buffer.alloc(32, 2)
const itemId = number => `7a4f3c1e-5b2d-4c8a-9e61-${String(number).padStart(12, "0")}`

function listRow(id, key, name, extra = {}) {
  return {
    id,
    enc: spiski.encryptList(key, id, { name }),
    wrappedKey: spiski.wrapListKey(ACCOUNT_KEY, id, key),
    color: 0xff2196f3,
    sortOrder: 0,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    deletedAt: null,
    role: "member",
    permissions: { check: false, add: false, edit: false },
    ...extra,
  }
}

function itemRow(number, listId, key, content, extra = {}) {
  const id = itemId(number)
  return {
    id,
    listId,
    enc: spiski.encryptItem(key, listId, id, content),
    isChecked: false,
    sortOrder: number,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    deletedAt: null,
    movedAt: null,
    ...extra,
  }
}

/** A server that answers each sync with the next prepared page. */
function fakeServer(pages, { keyCheck = spiski.createKeyCheck(ACCOUNT_KEY, ACCOUNT_ID), state = "encrypted" } = {}) {
  const requests = []
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers })
  const fetch = async (url, init) => {
    const path = new URL(url).pathname
    requests.push({ path, headers: init.headers, body: init.body ? JSON.parse(init.body) : null })
    if (path === "/v1/me/encryption") return json(200, { state, keyCheck })
    if (path === "/v1/sync") {
      const page = pages.shift()
      if (!page) return json(200, { serverCursor: 99, hasMore: false, fullResync: false, changes: { lists: [], items: [] }, revokedLists: [] })
      if (page instanceof Error) throw page
      if (page.status) return json(page.status, page.body, page.headers)
      return json(200, { hasMore: false, fullResync: false, revokedLists: [], ...page })
    }
    return json(404, {})
  }
  return { fetch, requests, syncs: () => requests.filter(request => request.path === "/v1/sync") }
}

function session(server, options = {}) {
  return new AccountSession({ accountCode: ACCOUNT_CODE, apiUrl: "https://spiski.test", live: false, fetch: server.fetch, ...options })
}

test("pulls, decrypts and sorts lists and items", async () => {
  const server = fakeServer([{
    serverCursor: 5,
    changes: {
      lists: [listRow(LIST_B, KEY_B, "Todo", { sortOrder: 1 }), listRow(LIST_A, KEY_A, "Wocheneinkauf")],
      items: [
        itemRow(2, LIST_A, KEY_A, { name: "Mehl", quantity: 1, unit: "kg" }),
        itemRow(1, LIST_A, KEY_A, { name: "Milch", quantity: 2, unit: "l", note: "Bio" }),
        itemRow(3, LIST_A, KEY_A, { name: "Butter" }, { isChecked: true }),
        itemRow(4, LIST_A, KEY_A, { name: "Brot" }, { movedAt: "2026-11-02T10:00:00.000Z" }),
        itemRow(5, LIST_A, KEY_A, { name: "Alt" }, { deletedAt: "2026-11-02T10:00:00.000Z" }),
        itemRow(6, LIST_B, KEY_B, { name: "Steuer" }),
      ],
    },
  }])
  const updates = []
  const account = session(server, { onUpdate: snapshot => updates.push(snapshot) })
  await account.refresh()

  const snapshot = account.snapshot()
  assert.equal(snapshot.status, "ok")
  assert.equal(typeof snapshot.lastSync, "number")
  assert.deepEqual(snapshot.lists.map(list => list.name), ["Wocheneinkauf", "Todo"])
  assert.deepEqual(snapshot.lists[0].items, [
    { id: itemId(1), name: "Milch", quantity: 2, unit: "l", note: "Bio", unreadable: false, done: false },
    { id: itemId(2), name: "Mehl", quantity: 1, unit: "kg", note: null, unreadable: false, done: false },
    { id: itemId(3), name: "Butter", quantity: null, unit: null, note: null, unreadable: false, done: true },
    { id: itemId(4), name: "Brot", quantity: null, unit: null, note: null, unreadable: false, done: true },
  ])
  assert.equal(snapshot.lists[0].color, 0xff2196f3)
  assert.deepEqual(updates, [snapshot])

  // Nothing secret leaves the session.
  const serialized = JSON.stringify(snapshot)
  assert.ok(!serialized.includes("v1."))
  assert.ok(!serialized.includes(ACCOUNT_ID))

  const [sync] = server.syncs()
  assert.equal(sync.headers.Authorization, `Bearer ${ACCOUNT_ID}`)
  assert.equal(sync.headers["X-Spiski-Protocol"], "3")
  assert.deepEqual(Object.keys(sync.body).sort(), ["clientId", "limit", "since"])
  assert.equal(sync.body.since, 0)
})

test("follows hasMore and continues from the cursor on the next sync", async () => {
  const server = fakeServer([
    { serverCursor: 2, hasMore: true, changes: { lists: [listRow(LIST_A, KEY_A, "Einkauf")], items: [itemRow(1, LIST_A, KEY_A, { name: "Milch" })] } },
    { serverCursor: 3, changes: { lists: [], items: [itemRow(2, LIST_A, KEY_A, { name: "Mehl" })] } },
    { serverCursor: 4, changes: { lists: [], items: [itemRow(1, LIST_A, KEY_A, { name: "Milch" }, { isChecked: true })] } },
  ])
  const account = session(server)
  await account.refresh()
  assert.deepEqual(server.syncs().map(sync => sync.body.since), [0, 2])
  assert.deepEqual(account.snapshot().lists[0].items.map(item => item.name), ["Milch", "Mehl"])

  await account.refresh()
  assert.equal(server.syncs()[2].body.since, 3)
  assert.deepEqual(account.snapshot().lists[0].items.map(item => item.done), [true, false])
  // The key check is verified once, not on every sync.
  assert.equal(server.requests.filter(request => request.path === "/v1/me/encryption").length, 1)
})

test("an update of the list row without a wrapped key keeps the items readable", async () => {
  const renamed = listRow(LIST_A, KEY_A, "Neu")
  delete renamed.wrappedKey
  const server = fakeServer([
    { serverCursor: 2, changes: { lists: [listRow(LIST_A, KEY_A, "Alt")], items: [itemRow(1, LIST_A, KEY_A, { name: "Milch" })] } },
    { serverCursor: 3, changes: { lists: [renamed], items: [] } },
  ])
  const account = session(server)
  await account.refresh()
  await account.refresh()
  const [list] = account.snapshot().lists
  assert.equal(list.name, "Neu")
  assert.equal(list.items[0].name, "Milch")
})

test("removes revoked and deleted lists", async () => {
  const server = fakeServer([
    {
      serverCursor: 4,
      changes: {
        lists: [listRow(LIST_A, KEY_A, "Einkauf"), listRow(LIST_B, KEY_B, "Todo")],
        items: [itemRow(1, LIST_A, KEY_A, { name: "Milch" }), itemRow(2, LIST_B, KEY_B, { name: "Steuer" })],
      },
    },
    { serverCursor: 6, revokedLists: [LIST_A], changes: { lists: [listRow(LIST_B, KEY_B, "Todo", { deletedAt: "2026-11-03T10:00:00.000Z" })], items: [] } },
    { serverCursor: 7, changes: { lists: [listRow(LIST_B, KEY_B, "Todo")], items: [] } },
  ])
  const account = session(server)
  await account.refresh()
  assert.equal(account.snapshot().lists.length, 2)

  await account.refresh()
  assert.deepEqual(account.snapshot().lists, [])
  assert.equal(account.items.has(itemId(1)), false)

  // The owner restored the list from the archive: its items are still there.
  await account.refresh()
  assert.deepEqual(account.snapshot().lists.map(list => [list.name, list.items.length]), [["Todo", 1]])
})

test("fullResync drops everything the server no longer delivers", async () => {
  const server = fakeServer([
    { serverCursor: 9, changes: { lists: [listRow(LIST_A, KEY_A, "Einkauf"), listRow(LIST_B, KEY_B, "Todo")], items: [] } },
    { serverCursor: 1, fullResync: true, changes: { lists: [listRow(LIST_B, KEY_B, "Todo")], items: [] } },
  ])
  const account = session(server)
  await account.refresh()
  await account.refresh()
  assert.deepEqual(account.snapshot().lists.map(list => list.name), ["Todo"])
  assert.equal(account.cursor, 1)
})

test("rows that do not decrypt are marked, not dropped", async () => {
  const foreign = listRow(LIST_B, KEY_B, "Fremd")
  foreign.wrappedKey = spiski.wrapListKey(Buffer.alloc(32, 9), LIST_B, KEY_B)
  const swapped = itemRow(2, LIST_A, KEY_A, { name: "Vertauscht" })
  swapped.enc = spiski.encryptItem(KEY_A, LIST_A, itemId(3), { name: "Vertauscht" })
  const server = fakeServer([{
    serverCursor: 5,
    changes: {
      lists: [listRow(LIST_A, KEY_A, "Einkauf"), foreign],
      items: [itemRow(1, LIST_A, KEY_A, { name: "Milch" }), swapped, itemRow(4, LIST_B, KEY_B, { name: "Geheim" })],
    },
  }])
  const account = session(server)
  await account.refresh()
  const [readable, unreadable] = account.snapshot().lists
  assert.deepEqual(readable.items.map(item => [item.name, item.unreadable]), [["Milch", false], [null, true]])
  assert.equal(unreadable.name, null)
  assert.equal(unreadable.unreadable, true)
  assert.deepEqual(unreadable.items.map(item => [item.name, item.unreadable]), [[null, true]])
})

test("a network failure keeps the last state and reports it", async () => {
  const server = fakeServer([
    { serverCursor: 2, changes: { lists: [listRow(LIST_A, KEY_A, "Einkauf")], items: [] } },
    new TypeError("fetch failed"),
    { status: 429, body: { type: "https://spiski.app/problems/rate-limited", title: "Too Many Requests", status: 429, detail: "" }, headers: { "Retry-After": "42" } },
    { serverCursor: 3, changes: { lists: [], items: [] } },
  ])
  const account = session(server)
  await account.refresh()
  const { lastSync } = account.snapshot()

  assert.equal(await account.refresh(), null)
  assert.equal(account.snapshot().status, "network")
  assert.equal(account.snapshot().lastSync, lastSync)
  assert.deepEqual(account.snapshot().lists.map(list => list.name), ["Einkauf"])

  assert.equal(await account.refresh(), 42)
  assert.equal(account.snapshot().status, "server")

  await account.refresh()
  assert.equal(account.snapshot().status, "ok")
})

test("a wrong key or an account without encryption never syncs", async () => {
  const wrongKey = fakeServer([], { keyCheck: spiski.createKeyCheck(Buffer.alloc(32, 9), ACCOUNT_ID) })
  const first = session(wrongKey)
  await first.refresh()
  assert.equal(first.snapshot().status, "key-mismatch")
  assert.equal(wrongKey.syncs().length, 0)

  const plaintext = fakeServer([], { state: "plaintext", keyCheck: null })
  const second = session(plaintext)
  await second.refresh()
  assert.equal(second.snapshot().status, "not-encrypted")
  assert.equal(plaintext.syncs().length, 0)
})

test("an invalid account code or url is a status, not an exception", async () => {
  const server = fakeServer([])
  const badCode = session(server, { accountCode: "nonsense" })
  await badCode.refresh()
  badCode.start()
  assert.equal(badCode.snapshot().status, "invalid-code")

  const badUrl = session(server, { apiUrl: "http://spiski.example" })
  assert.equal(badUrl.snapshot().status, "invalid-url")
  assert.equal(server.requests.length, 0)
})

test("concurrent refreshes share one run and trigger one more", async () => {
  const server = fakeServer([
    { serverCursor: 1, changes: { lists: [listRow(LIST_A, KEY_A, "Einkauf")], items: [] } },
    { serverCursor: 2, changes: { lists: [], items: [] } },
  ])
  const account = session(server)
  await Promise.all([account.refresh(), account.refresh(), account.refresh()])
  assert.equal(server.syncs().length, 2)
})

test("the update interval has a lower bound and a default", () => {
  const account = session(fakeServer([]))
  account.setUpdateInterval(1)
  assert.equal(account.updateInterval, 10)
  account.setUpdateInterval("120")
  assert.equal(account.updateInterval, 120)
  account.setUpdateInterval(undefined)
  assert.equal(account.updateInterval, 300)
})

test("SSE parser: events across chunks, comments and line endings", () => {
  const events = []
  const parser = createSseParser(data => events.push(data))
  parser.feed(":heartbeat\n\n")
  parser.feed("id: 1\ndata: {\"ori")
  parser.feed("gin\":null}\n")
  assert.deepEqual(events, [])
  parser.feed("\n")
  parser.feed("data: a\r\ndata:b\r\n\r")
  parser.feed("\nevent: ping\n\ndata\n\n")
  assert.deepEqual(events, ["{\"origin\":null}", "a\nb", ""])
})
