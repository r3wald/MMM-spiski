/**
 * Spiski end-to-end encryption, client side.
 *
 * Mirrors the app's Dart implementation (app/lib/data/crypto): AES-256-GCM,
 * rows as "v1.<nonce>.<ciphertext>", the account code and the invite link.
 * Uses only Node's built-in crypto.
 */
const crypto = require("node:crypto")

const KEY_LENGTH = 32
const NONCE_LENGTH = 12
const TAG_LENGTH = 16
const PADDING_BLOCK = 32
const ENC_VERSION = "v1"
const KEY_CHECK_TEXT = "spiski-key-check"
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Wrong key, tampered text, or a ciphertext that belongs to another row. */
class DecryptionError extends Error {
  constructor(message = "Decryption failed") {
    super(message)
    this.name = "DecryptionError"
  }
}

/** `reason` is one of: empty, characters, length, version, checksum. */
class AccountCodeError extends Error {
  constructor(reason) {
    super(`Invalid account code (${reason})`)
    this.name = "AccountCodeError"
    this.reason = reason
  }
}

/** Additional authenticated data: binds a ciphertext to its row. */
const aad = {
  list: listId => `spiski/v1|list|${listId.toLowerCase()}`,
  item: (listId, itemId) => `spiski/v1|item|${listId.toLowerCase()}|${itemId.toLowerCase()}`,
  key: listId => `spiski/v1|key|${listId.toLowerCase()}`,
  check: accountId => `spiski/v1|check|${accountId.toLowerCase()}`,
}

function b64u(bytes) {
  return Buffer.from(bytes).toString("base64url")
}

function unb64u(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new DecryptionError("Not base64url")
  return Buffer.from(text, "base64url")
}

/** Appends 0x80, then 0x00 up to a multiple of the padding block. */
function pad(data) {
  const length = Math.floor((data.length + PADDING_BLOCK) / PADDING_BLOCK) * PADDING_BLOCK
  const out = Buffer.alloc(length)
  Buffer.from(data).copy(out)
  out[data.length] = 0x80
  return out
}

function unpad(data) {
  const end = data.lastIndexOf(0x80)
  if (end < 0 || data.length % PADDING_BLOCK !== 0 || data.subarray(end + 1).some(byte => byte !== 0)) {
    throw new DecryptionError("Invalid padding")
  }
  return data.subarray(0, end)
}

function checkKey(key) {
  if (!key || key.length !== KEY_LENGTH) throw new TypeError(`Key must be ${KEY_LENGTH} bytes`)
}

/**
 * Encrypts `plain` and returns the `enc` string.
 * `nonce` is only for tests with fixed vectors; never reuse one in production.
 */
function sealEnc(key, aadText, plain, { padded = false, nonce = crypto.randomBytes(NONCE_LENGTH) } = {}) {
  checkKey(key)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce)
  cipher.setAAD(Buffer.from(aadText, "utf8"))
  const body = padded ? pad(Buffer.from(plain)) : Buffer.from(plain)
  const sealed = Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()])
  return `${ENC_VERSION}.${b64u(nonce)}.${b64u(sealed)}`
}

/** Reverses `sealEnc`. Throws DecryptionError for anything that does not fit. */
function openEnc(key, aadText, enc, { padded = false } = {}) {
  checkKey(key)
  if (typeof enc !== "string") throw new DecryptionError("Missing ciphertext")
  const parts = enc.split(".")
  if (parts.length !== 3 || parts[0] !== ENC_VERSION) throw new DecryptionError("Unknown format")
  const nonce = unb64u(parts[1])
  const sealed = unb64u(parts[2])
  if (nonce.length !== NONCE_LENGTH || sealed.length < TAG_LENGTH) throw new DecryptionError("Invalid lengths")

  const split = sealed.length - TAG_LENGTH
  let clear
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce)
    decipher.setAAD(Buffer.from(aadText, "utf8"))
    decipher.setAuthTag(sealed.subarray(split))
    clear = Buffer.concat([decipher.update(sealed.subarray(0, split)), decipher.final()])
  } catch {
    throw new DecryptionError()
  }
  return padded ? unpad(clear) : clear
}

function openJson(key, aadText, enc) {
  const clear = openEnc(key, aadText, enc, { padded: true })
  let json
  try {
    json = JSON.parse(clear.toString("utf8"))
  } catch {
    throw new DecryptionError("Content is not valid JSON")
  }
  if (json === null || typeof json !== "object" || typeof json.n !== "string") {
    throw new DecryptionError("Content has unexpected fields")
  }
  return json
}

function sealJson(key, aadText, json, options) {
  return sealEnc(key, aadText, Buffer.from(JSON.stringify(json), "utf8"), { ...options, padded: true })
}

function encryptList(listKey, listId, content, options) {
  return sealJson(listKey, aad.list(listId), { n: content.name }, options)
}

function decryptList(listKey, listId, enc) {
  return { name: openJson(listKey, aad.list(listId), enc).n }
}

function encryptItem(listKey, listId, itemId, content, options) {
  const json = { n: content.name }
  if (content.quantity != null) json.q = content.quantity
  if (content.unit != null) json.u = content.unit
  if (content.note != null) json.t = content.note
  return sealJson(listKey, aad.item(listId, itemId), json, options)
}

function decryptItem(listKey, listId, itemId, enc) {
  const json = openJson(listKey, aad.item(listId, itemId), enc)
  return {
    name: json.n,
    quantity: typeof json.q === "number" ? json.q : null,
    unit: typeof json.u === "string" ? json.u : null,
    note: typeof json.t === "string" ? json.t : null,
  }
}

/** Wraps a list key with the account key (`wrappedKey`). */
function wrapListKey(accountKey, listId, listKey, options) {
  checkKey(listKey)
  return sealEnc(accountKey, aad.key(listId), listKey, options)
}

function unwrapListKey(accountKey, listId, wrappedKey) {
  const bytes = openEnc(accountKey, aad.key(listId), wrappedKey)
  if (bytes.length !== KEY_LENGTH) throw new DecryptionError("List key has the wrong length")
  return bytes
}

/** Check value of the account key. The server stores it but cannot verify it. */
function createKeyCheck(accountKey, accountId, options) {
  return sealEnc(accountKey, aad.check(accountId), Buffer.from(KEY_CHECK_TEXT, "utf8"), options)
}

function verifyKeyCheck(accountKey, accountId, keyCheck) {
  try {
    return openEnc(accountKey, aad.check(accountId), keyCheck).toString("utf8") === KEY_CHECK_TEXT
  } catch {
    return false
  }
}

// --- Account code -----------------------------------------------------------
// Bytes: 0x01 | accountId (16) | key (32) | checksum (4, SHA-256 of the first 49)
// Text:  Crockford base32, 85 symbols, groups of five.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const CODE_VERSION = 0x01
const PAYLOAD_LENGTH = 1 + 16 + KEY_LENGTH
const CHECKSUM_LENGTH = 4
const SYMBOL_COUNT = 85

function checksum(payload) {
  return crypto.createHash("sha256").update(payload).digest().subarray(0, CHECKSUM_LENGTH)
}

function base32Encode(bytes) {
  let out = ""
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(buffer >> bits) & 31]
    }
    buffer &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31]
  return out
}

function base32Decode(symbols) {
  const values = []
  for (const symbol of symbols) {
    const char = symbol === "O" ? "0" : symbol === "I" || symbol === "L" ? "1" : symbol
    const value = ALPHABET.indexOf(char)
    if (value < 0) throw new AccountCodeError("characters")
    values.push(value)
  }
  if (values.length !== SYMBOL_COUNT) throw new AccountCodeError("length")

  const bytes = Buffer.alloc(PAYLOAD_LENGTH + CHECKSUM_LENGTH)
  let buffer = 0
  let bits = 0
  let index = 0
  for (const value of values) {
    buffer = (buffer << 5) | value
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes[index++] = (buffer >> bits) & 0xff
      buffer &= (1 << bits) - 1
    }
  }
  // Surplus bits of the last symbol must be zero, or one code had several spellings.
  if (buffer !== 0) throw new AccountCodeError("checksum")
  return bytes
}

function encodeAccountCode(accountId, key) {
  const id = accountId.toLowerCase()
  if (!UUID_PATTERN.test(id)) throw new TypeError("accountId is not a UUID")
  checkKey(key)
  const payload = Buffer.concat([Buffer.from([CODE_VERSION]), Buffer.from(id.replaceAll("-", ""), "hex"), Buffer.from(key)])
  const symbols = base32Encode(Buffer.concat([payload, checksum(payload)]))
  return symbols.match(/.{1,5}/g).join("-")
}

/**
 * Reads an account code. Case, hyphens, whitespace and the look-alikes
 * O/0 and I/L/1 do not matter. Throws AccountCodeError.
 */
function parseAccountCode(input) {
  const symbols = String(input ?? "").replace(/[\s-]/g, "").toUpperCase()
  if (symbols === "") throw new AccountCodeError("empty")
  const bytes = base32Decode(symbols)
  const payload = bytes.subarray(0, PAYLOAD_LENGTH)
  if (payload[0] !== CODE_VERSION) throw new AccountCodeError("version")
  if (!checksum(payload).equals(bytes.subarray(PAYLOAD_LENGTH))) throw new AccountCodeError("checksum")
  const hex = payload.subarray(1, 17).toString("hex")
  return {
    accountId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    key: Buffer.from(payload.subarray(17)),
  }
}

// --- Invite link ------------------------------------------------------------

/**
 * Reads `https://<host>/join/<code>#k=<list key>&l=<listId>`.
 * Returns null without a valid code. `listKey`/`listId` are null when the
 * fragment is missing or broken (e.g. cut off by a messenger).
 */
function parseShareLink(input) {
  const text = String(input ?? "").trim()
  const hash = text.indexOf("#")
  const body = hash < 0 ? text : text.slice(0, hash)
  const fromLink = /\/join\/([0-9A-Za-z-]+)/.exec(body)?.[1]
  const code = (fromLink ?? body).replace(/[\s-]/g, "").toUpperCase()
  if (!/^[0-9A-Z]{24}$/.test(code)) return null

  const params = new URLSearchParams(hash < 0 ? "" : text.slice(hash + 1))
  const rawKey = params.get("k")
  const listId = params.get("l")?.toLowerCase() ?? null
  let listKey = null
  if (rawKey && /^[A-Za-z0-9_-]+$/.test(rawKey)) {
    const bytes = Buffer.from(rawKey, "base64url")
    if (bytes.length === KEY_LENGTH) listKey = bytes
  }
  const complete = listKey !== null && listId !== null && UUID_PATTERN.test(listId)

  let origin = null
  try {
    origin = new URL(body).origin
  } catch {
    // A bare code or path carries no host.
  }
  return { code, origin, listKey: complete ? listKey : null, listId: complete ? listId : null }
}

module.exports = {
  KEY_LENGTH,
  UUID_PATTERN,
  DecryptionError,
  AccountCodeError,
  aad,
  pad,
  unpad,
  sealEnc,
  openEnc,
  encryptList,
  decryptList,
  encryptItem,
  decryptItem,
  wrapListKey,
  unwrapListKey,
  createKeyCheck,
  verifyKeyCheck,
  encodeAccountCode,
  parseAccountCode,
  parseShareLink,
}
