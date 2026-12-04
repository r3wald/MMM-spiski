/* global config */

Module.register("MMM-Spiski", {

  defaults: {
    // Account code of the mirror's own Spiski account (see README).
    // Leave empty to read it from the environment variable SPISKI_ACCOUNT_CODE.
    accountCode: "",
    apiUrl: "https://spiski.r3wald.net",
    // Lists to show, in this order. Empty: every list the account can see.
    listIds: [],
    showChecked: false,
    showNotes: false,
    // Rows per list; 0 shows all.
    maxItems: 10,
    // Fallback polling in seconds. Changes normally arrive through live updates.
    updateInterval: 300,
    animationSpeed: 1000,
  },

  /** Statuses that only a change of the configuration can fix. */
  configErrors: {
    "missing-code": "ERROR_MISSING_CODE",
    "invalid-code": "ERROR_INVALID_CODE",
    "invalid-url": "ERROR_INVALID_URL",
    "key-mismatch": "ERROR_KEY_MISMATCH",
    "not-encrypted": "ERROR_NOT_ENCRYPTED",
    "upgrade-required": "ERROR_UPGRADE_REQUIRED",
  },

  /** Show the age of the data once it is older than this (milliseconds). */
  staleAfter: 5 * 60 * 1000,

  getStyles() {
    return ["MMM-Spiski.css"]
  },

  getTranslations() {
    return {
      en: "translations/en.json",
      de: "translations/de.json",
    }
  },

  start() {
    this.spiski = null
    this.sendSocketNotification("SPISKI_INIT", {
      identifier: this.identifier,
      accountCode: this.config.accountCode,
      apiUrl: this.config.apiUrl,
      updateInterval: this.config.updateInterval,
    })
  },

  socketNotificationReceived(notification, payload) {
    if (notification !== "SPISKI_DATA" || payload.identifier !== this.identifier) return
    this.spiski = payload
    this.updateDom(this.config.animationSpeed)
  },

  getDom() {
    const wrapper = document.createElement("div")
    wrapper.className = "spiski"
    const state = this.spiski

    if (!state || (state.status === "loading" && state.lists.length === 0)) {
      wrapper.appendChild(this.message("LOADING"))
      return wrapper
    }
    if (this.configErrors[state.status]) {
      wrapper.appendChild(this.message(this.configErrors[state.status]))
      return wrapper
    }
    if (state.lastSync === null) {
      wrapper.appendChild(this.message("ERROR_NETWORK"))
      return wrapper
    }

    const lists = this.selectLists(state.lists)
    if (lists.length === 0) wrapper.appendChild(this.message("NO_LISTS"))
    for (const list of lists) wrapper.appendChild(this.renderList(list))

    if (state.status !== "ok" && Date.now() - state.lastSync > this.staleAfter) {
      wrapper.appendChild(this.message("STALE", { time: this.formatTime(state.lastSync) }, "spiski-stale xsmall dimmed"))
    }
    return wrapper
  },

  /** The configured lists in the configured order, or all of them. */
  selectLists(lists) {
    const wanted = Array.isArray(this.config.listIds) ? this.config.listIds : [this.config.listIds]
    const ids = wanted.map(id => String(id).trim().toLowerCase()).filter(id => id !== "")
    if (ids.length === 0) return lists
    return ids.map(id => lists.find(list => list.id === id) ?? { id, missing: true })
  },

  renderList(list) {
    const section = document.createElement("div")
    section.className = "spiski-list"

    if (list.missing) {
      section.appendChild(this.message("LIST_UNAVAILABLE", { id: list.id.slice(0, 8) }))
      return section
    }

    const title = document.createElement("div")
    title.className = "spiski-title bright"
    const dot = document.createElement("span")
    dot.className = "spiski-dot"
    dot.style.backgroundColor = this.cssColor(list.color)
    title.appendChild(dot)
    const name = document.createElement("span")
    name.textContent = list.unreadable ? this.unreadableText() : list.name
    title.appendChild(name)
    section.appendChild(title)

    const open = list.items.filter(item => !item.done)
    const rows = this.config.showChecked ? open.concat(list.items.filter(item => item.done)) : open
    if (rows.length === 0) {
      section.appendChild(this.message("EMPTY"))
      return section
    }

    const limit = Number(this.config.maxItems) > 0 ? Number(this.config.maxItems) : rows.length
    const table = document.createElement("table")
    table.className = "spiski-items small"
    for (const item of rows.slice(0, limit)) table.appendChild(this.renderItem(item))
    section.appendChild(table)

    if (rows.length > limit) {
      section.appendChild(this.message("MORE", { count: rows.length - limit }, "spiski-more xsmall dimmed"))
    }
    return section
  },

  renderItem(item) {
    const row = document.createElement("tr")
    row.className = item.done ? "spiski-item spiski-done" : "spiski-item"

    const quantity = document.createElement("td")
    quantity.className = "spiski-quantity light"
    quantity.textContent = this.formatQuantity(item)
    row.appendChild(quantity)

    const cell = document.createElement("td")
    cell.className = "spiski-name"
    const name = document.createElement("span")
    name.className = "spiski-text"
    // textContent throughout: list content is written by other people.
    name.textContent = item.unreadable ? this.unreadableText() : item.name
    cell.appendChild(name)
    if (this.config.showNotes && item.note) {
      const note = document.createElement("div")
      note.className = "spiski-note xsmall dimmed"
      note.textContent = item.note
      cell.appendChild(note)
    }
    row.appendChild(cell)
    return row
  },

  message(key, variables = {}, className = "spiski-message small dimmed") {
    const element = document.createElement("div")
    element.className = className
    element.textContent = this.translate(key, variables)
    return element
  },

  unreadableText() {
    return `🔒 ${this.translate("UNREADABLE")}`
  },

  formatQuantity(item) {
    const parts = []
    if (typeof item.quantity === "number") {
      parts.push(item.quantity.toLocaleString(config.language, { maximumFractionDigits: 3 }))
    }
    if (item.unit) parts.push(item.unit)
    return parts.join(" ")
  },

  formatTime(timestamp) {
    const date = new Date(timestamp)
    const sameDay = date.toDateString() === new Date().toDateString()
    const options = sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
    return date.toLocaleString(config.language, options)
  },

  /** Spiski stores Flutter's ARGB value; the mirror ignores the alpha byte. */
  cssColor(argb) {
    if (!Number.isInteger(argb)) return "transparent"
    return `rgb(${(argb >> 16) & 0xff}, ${(argb >> 8) & 0xff}, ${argb & 0xff})`
  },
})
