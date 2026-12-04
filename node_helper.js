const Log = require("logger")
const NodeHelper = require("node_helper")
const { DEFAULT_API_URL } = require("./lib/api")
const { AccountSession } = require("./lib/session")

const log = {
  info: message => Log.info(`[MMM-Spiski] ${message}`),
  warn: message => Log.warn(`[MMM-Spiski] ${message}`),
  error: message => Log.error(`[MMM-Spiski] ${message}`),
}

module.exports = NodeHelper.create({

  start() {
    /** One session per account, shared by all module instances that use it. */
    this.sessions = new Map()
    /** Module instance identifier -> session key. */
    this.instances = new Map()
  },

  stop() {
    for (const { session } of this.sessions.values()) session.stop()
  },

  socketNotificationReceived(notification, payload) {
    if (notification !== "SPISKI_INIT") return

    const { identifier, updateInterval } = payload
    const apiUrl = payload.apiUrl || DEFAULT_API_URL
    // The config wins; the environment keeps the secret out of the browser.
    const accountCode = payload.accountCode || process.env.SPISKI_ACCOUNT_CODE || ""
    if (accountCode.trim() === "") {
      this.sendSocketNotification("SPISKI_DATA", { identifier, status: "missing-code", lastSync: null, lists: [] })
      return
    }

    const key = `${apiUrl}\n${accountCode}`
    let entry = this.sessions.get(key)
    if (!entry) {
      entry = { intervals: new Map() }
      entry.session = new AccountSession({
        accountCode,
        apiUrl,
        updateInterval,
        log,
        onUpdate: snapshot => this.publish(key, snapshot),
      })
      this.sessions.set(key, entry)
    }
    this.instances.set(identifier, key)

    // Several instances may ask for different intervals: the shortest wins.
    entry.intervals.set(identifier, Number(updateInterval))
    const wanted = [...entry.intervals.values()].filter(value => Number.isFinite(value) && value > 0)
    entry.session.setUpdateInterval(wanted.length > 0 ? Math.min(...wanted) : undefined)

    // A reloaded browser gets the current state at once, not at the next sync.
    this.sendSocketNotification("SPISKI_DATA", { identifier, ...entry.session.snapshot() })
    entry.session.start()
  },

  publish(key, snapshot) {
    for (const [identifier, sessionKey] of this.instances) {
      if (sessionKey === key) this.sendSocketNotification("SPISKI_DATA", { identifier, ...snapshot })
    }
  },
})
