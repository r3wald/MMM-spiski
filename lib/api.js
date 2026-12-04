/**
 * Minimal client for the Spiski sync API (api/openapi.yaml).
 *
 * The account id is the bearer token and therefore a secret: it never appears
 * in an error message or log line.
 */

const DEFAULT_API_URL = "https://spiski.r3wald.net"

/**
 * 2 = encrypted rows, 3 = permissions per member. Invites with restricted
 * permissions (the read-only ones a mirror should get) need 3.
 */
const PROTOCOL_VERSION = "3"

/** The server answered with an error status. */
class ApiError extends Error {
  constructor(status, problem, detail, retryAfter) {
    super(`Spiski API answered ${status}${problem ? ` (${problem})` : ""}`)
    this.name = "ApiError"
    this.status = status
    /** Last path segment of the problem type, e.g. "invite-used". */
    this.problem = problem
    this.detail = detail
    /** Seconds from the Retry-After header, or null. */
    this.retryAfter = retryAfter
  }
}

/** The server could not be reached (offline, DNS, TLS, timeout). */
class NetworkError extends Error {
  constructor(cause) {
    super(`Spiski API not reachable: ${cause?.cause?.code ?? cause?.name ?? "error"}`)
    this.name = "NetworkError"
  }
}

function normalizeApiUrl(url) {
  const text = String(url || DEFAULT_API_URL).trim().replace(/\/+$/, "")
  const parsed = new URL(text)
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    // The bearer token grants access to the account: never send it in clear text.
    throw new TypeError("apiUrl must use https")
  }
  return text
}

class SpiskiApi {
  constructor({ apiUrl, accountId, fetch = globalThis.fetch, timeout = 20000 }) {
    this.apiUrl = normalizeApiUrl(apiUrl)
    this.accountId = accountId
    this.fetch = fetch
    this.timeout = timeout
  }

  async send(method, path, body) {
    const headers = {
      "Accept": "application/json",
      "Authorization": `Bearer ${this.accountId}`,
      "X-Spiski-Protocol": PROTOCOL_VERSION,
    }
    if (body !== undefined) headers["Content-Type"] = "application/json"

    let response
    let text
    try {
      response = await this.fetch(`${this.apiUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      })
      text = await response.text()
    } catch (error) {
      throw new NetworkError(error)
    }

    let json = null
    try {
      json = text === "" ? null : JSON.parse(text)
    } catch {
      // Not JSON: an error page of a proxy, handled by the status below.
    }
    if (!response.ok) {
      const problem = typeof json?.type === "string" ? json.type.split("/").pop() : null
      const retryAfter = Number.parseInt(response.headers.get("retry-after"), 10)
      throw new ApiError(response.status, problem, typeof json?.detail === "string" ? json.detail : null, Number.isFinite(retryAfter) ? retryAfter : null)
    }
    return json
  }

  /** Pull only: this client never pushes changes. */
  sync({ since, clientId, limit = 1000 }) {
    return this.send("POST", "/v1/sync", { since, clientId, limit })
  }

  encryptionStatus() {
    return this.send("GET", "/v1/me/encryption")
  }

  /** A new account without rows goes straight to `commit`, with its key check. */
  commitEncryption({ clientId, keyCheck }) {
    return this.send("POST", "/v1/me/encryption/commit", { clientId, keyCheck })
  }

  async joinList(code, wrappedKey) {
    const json = await this.send("POST", `/v1/shares/${encodeURIComponent(code)}`, { wrappedKey })
    return json.listId
  }

  /** Hub, topic and subscription token for live updates. */
  live() {
    return this.send("GET", "/v1/live")
  }
}

module.exports = { DEFAULT_API_URL, PROTOCOL_VERSION, ApiError, NetworkError, SpiskiApi, normalizeApiUrl }
