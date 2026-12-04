const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const { test } = require("node:test")
const spiski = require("../lib/crypto")

// Vectors from the Spiski app (app/test/data/crypto/vectors.dart). The same
// values come out of WebCrypto, OpenSSL and the Dart package `cryptography`.
const LIST_ID = "2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a01"
const ITEM_ID = "7a4f3c1e-5b2d-4c8a-9e61-0d2f8b7c3a22"
const ACCOUNT_ID = "6f1c1a4e-0b1e-4f6a-9a53-3f3b7c1d2e90"
const ACCOUNT_KEY = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex")
const LIST_KEY = Buffer.from("a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf", "hex")
const ACCOUNT_CODE = "05QHR-6JE1C-F4YTM-TACZK-PZ0X5-T8000-820C2-0A1G7-104GM-2RC1M-70Y40-H289H-858P2-WC1J6-GV3GE-HW7TH-9P6ZW"
const ACCOUNT_CODE_FF = "04000-00000-04004-00000-00000-00FZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZW5-K32S0"

const ITEM_PLAIN = "{\"n\":\"Äpfel & Öl – Käse 🧀\",\"q\":0.5,\"u\":\"kg\",\"t\":\"Bio, „regional\\\"\"}"
const ITEM_ENC = "v1.ERITFBUWFxgZICEi.mtIlU_VmwI5Of529M3PogOs6ZzczhLj_vaDmexzgHQyfdXs188IvPwfI_uqMJc1PoXPE48j2XcQCTTtvxnlASkRq-DLHV6QxzeSxKZPt5i4yuA3qmAH_nOmNoXgKBLR829ag6JishCcLr9o9hAZbzA"
const LIST_ENC = "v1.ISIjJCUmJygpMDEy.3CJ2pHbxqC868g7onlbJzJZVtx7CqM2WFS46PNESSVdzEGUSrCw459kPgfTxorrm"
const WRAPPED_KEY = "v1.QUJDREVGR0hJUFFS.Bv6RtI7ufJ6FIWH9qO4N6sYSAYb_h-qpL5mF57eQzCYzc4v7166fZeYBirntuUDv"
const KEY_CHECK = "v1.UVJTVFVWV1hZYGFi.3FSDBPnHe89yt83WqxL58RFFWbDmqdpXg0I5qxGJ248"

const hex = text => Buffer.from(text, "hex")

test("AES-256-GCM matches the GCM specification, test case 16", () => {
  const key = hex("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308")
  const plain = hex("d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39")
  // This vector's AAD is binary, so it goes to the cipher directly: sealEnc takes text.
  const aadBytes = hex("feedfacedeadbeeffeedfacedeadbeefabaddad2")
  const cipher = crypto.createCipheriv("aes-256-gcm", key, hex("cafebabefacedbaddecaf888"))
  cipher.setAAD(aadBytes)
  const sealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  assert.equal(sealed.toString("hex"), "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f66276fc6ece0f4e1768cddf8853bb2d551b")
})

test("empty plaintext", () => {
  const enc = spiski.sealEnc(ACCOUNT_KEY, "spiski/v1|test", Buffer.alloc(0), { nonce: hex("0102030405060708090a0b0c") })
  assert.equal(enc, "v1.AQIDBAUGBwgJCgsM.Qhy9Wq6109Xnulfok9MSvA")
  assert.equal(spiski.openEnc(ACCOUNT_KEY, "spiski/v1|test", enc).length, 0)
})

test("item with umlauts, emoji and padding", () => {
  const enc = spiski.sealEnc(LIST_KEY, spiski.aad.item(LIST_ID, ITEM_ID), Buffer.from(ITEM_PLAIN, "utf8"), {
    padded: true,
    nonce: hex("111213141516171819202122"),
  })
  assert.equal(enc, ITEM_ENC)
  assert.deepEqual(spiski.decryptItem(LIST_KEY, LIST_ID, ITEM_ID, ITEM_ENC), {
    name: "Äpfel & Öl – Käse 🧀",
    quantity: 0.5,
    unit: "kg",
    note: "Bio, „regional\"",
  })
})

test("list name with padding", () => {
  const enc = spiski.encryptList(LIST_KEY, LIST_ID, { name: "Wocheneinkauf" }, { nonce: hex("212223242526272829303132") })
  assert.equal(enc, LIST_ENC)
  assert.deepEqual(spiski.decryptList(LIST_KEY, LIST_ID, LIST_ENC), { name: "Wocheneinkauf" })
})

test("wrappedKey", () => {
  const wrapped = spiski.wrapListKey(ACCOUNT_KEY, LIST_ID, LIST_KEY, { nonce: hex("414243444546474849505152") })
  assert.equal(wrapped, WRAPPED_KEY)
  assert.deepEqual(spiski.unwrapListKey(ACCOUNT_KEY, LIST_ID, WRAPPED_KEY), LIST_KEY)
})

test("keyCheck", () => {
  const check = spiski.createKeyCheck(ACCOUNT_KEY, ACCOUNT_ID, { nonce: hex("515253545556575859606162") })
  assert.equal(check, KEY_CHECK)
  assert.equal(spiski.verifyKeyCheck(ACCOUNT_KEY, ACCOUNT_ID, KEY_CHECK), true)
  assert.equal(spiski.verifyKeyCheck(LIST_KEY, ACCOUNT_ID, KEY_CHECK), false)
  assert.equal(spiski.verifyKeyCheck(ACCOUNT_KEY, LIST_ID, KEY_CHECK), false)
  assert.equal(spiski.verifyKeyCheck(ACCOUNT_KEY, ACCOUNT_ID, "garbage"), false)
})

test("a ciphertext does not open in another row, list or with another key", () => {
  const other = "11111111-1111-4111-8111-111111111111"
  assert.throws(() => spiski.decryptItem(LIST_KEY, LIST_ID, other, ITEM_ENC), spiski.DecryptionError)
  assert.throws(() => spiski.decryptItem(LIST_KEY, other, ITEM_ID, ITEM_ENC), spiski.DecryptionError)
  assert.throws(() => spiski.decryptItem(ACCOUNT_KEY, LIST_ID, ITEM_ID, ITEM_ENC), spiski.DecryptionError)
  assert.throws(() => spiski.decryptList(LIST_KEY, LIST_ID, ITEM_ENC), spiski.DecryptionError)
})

test("malformed enc values are rejected, not thrown as other errors", () => {
  for (const enc of ["", "v1", "v2.AQIDBAUGBwgJCgsM.Qhy9Wq6109Xnulfok9MSvA", "v1.short.Qhy9Wq6109Xnulfok9MSvA", "v1.AQIDBAUGBwgJCgsM.+++", null, 42]) {
    assert.throws(() => spiski.openEnc(ACCOUNT_KEY, "spiski/v1|test", enc), spiski.DecryptionError)
  }
})

test("padding round trip at block boundaries", () => {
  for (const length of [0, 1, 31, 32, 33, 64]) {
    const data = Buffer.alloc(length, 0x41)
    const padded = spiski.pad(data)
    assert.equal(padded.length % 32, 0)
    assert.ok(padded.length > length)
    assert.deepEqual(Buffer.from(spiski.unpad(padded)), data)
  }
  assert.throws(() => spiski.unpad(Buffer.alloc(32)), spiski.DecryptionError)
})

test("account code encodes and parses the app's vectors", () => {
  assert.equal(spiski.encodeAccountCode(ACCOUNT_ID, ACCOUNT_KEY), ACCOUNT_CODE)
  assert.deepEqual(spiski.parseAccountCode(ACCOUNT_CODE), { accountId: ACCOUNT_ID, key: ACCOUNT_KEY })

  const ffId = "00000000-0000-4000-8000-000000000000"
  const ffKey = Buffer.alloc(32, 0xff)
  assert.equal(spiski.encodeAccountCode(ffId, ffKey), ACCOUNT_CODE_FF)
  assert.deepEqual(spiski.parseAccountCode(ACCOUNT_CODE_FF), { accountId: ffId, key: ffKey })
})

test("account code tolerates case, spacing and look-alike characters", () => {
  const sloppy = ACCOUNT_CODE.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")
  assert.deepEqual(spiski.parseAccountCode(`  ${sloppy}\n`), { accountId: ACCOUNT_ID, key: ACCOUNT_KEY })
})

test("account code reports why an input is invalid", () => {
  const reason = (input) => {
    try {
      spiski.parseAccountCode(input)
    } catch (error) {
      assert.ok(error instanceof spiski.AccountCodeError)
      return error.reason
    }
    return "accepted"
  }
  assert.equal(reason(""), "empty")
  assert.equal(reason(undefined), "empty")
  assert.equal(reason(ACCOUNT_CODE.slice(0, -1)), "length")
  assert.equal(reason(ACCOUNT_CODE.replace("05QHR", "05QHU")), "characters")
  assert.equal(reason(ACCOUNT_CODE.replace("05QHR", "09QHR")), "version")
  assert.equal(reason(ACCOUNT_CODE.replace("F4YTM", "F4YTN")), "checksum")
  // A bare account id (the pre-encryption pairing code) is too short.
  assert.equal(reason(ACCOUNT_ID), "length")
})

test("invite link with key, list id and host", () => {
  const key = LIST_KEY.toString("base64url")
  const link = spiski.parseShareLink(`https://spiski-dev.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA#k=${key}&l=${LIST_ID.toUpperCase()}`)
  assert.deepEqual(link, {
    code: "K3M9QZ7T2B8XWPRC4N6DHJFA",
    origin: "https://spiski-dev.r3wald.net",
    listKey: LIST_KEY,
    listId: LIST_ID,
  })
})

test("invite link without a usable fragment has a code but no key", () => {
  const cases = [
    "https://spiski.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA",
    "https://spiski.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA#k=tooshort&l=" + LIST_ID,
    `https://spiski.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA#k=${LIST_KEY.toString("base64url")}`,
    `https://spiski.r3wald.net/join/K3M9QZ7T2B8XWPRC4N6DHJFA#k=${LIST_KEY.toString("base64url")}&l=not-a-uuid`,
  ]
  for (const input of cases) {
    const link = spiski.parseShareLink(input)
    assert.equal(link.code, "K3M9QZ7T2B8XWPRC4N6DHJFA")
    assert.equal(link.listKey, null)
    assert.equal(link.listId, null)
  }
  assert.equal(spiski.parseShareLink("k3m9q-z7t2b-8xwpr-c4n6d-hjfa").origin, null)
  assert.equal(spiski.parseShareLink("https://example.org/"), null)
  assert.equal(spiski.parseShareLink(""), null)
})
