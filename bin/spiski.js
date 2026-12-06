#!/usr/bin/env node
/**
 * Setup commands for MMM-Spiski: create the mirror's own Spiski account and
 * join the lists that were shared with it. The running mirror only reads.
 */
const crypto = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const readline = require("node:readline/promises")
const { parseArgs } = require("node:util")
const { ApiError, DEFAULT_API_URL, SpiskiApi, normalizeApiUrl } = require("../lib/api")
const spiski = require("../lib/crypto")
const { ConfigEditError, MODULE_NAME, addSection, inspectConfig, replaceAccount, writeConfig } = require("../lib/mm-config")
const { AccountSession } = require("../lib/session")

const USAGE = `Usage: npm run <command> -- [options]
       node bin/spiski.js <command> [options]

Commands:
  create-account           Create a Spiski account for the mirror and print its account code
  join "<invite link>"     Join a list with the mirror's account and print its list id
  lists                    Show the lists the mirror's account can see

Options:
  --api-url <url>          Spiski server (default: ${DEFAULT_API_URL};
                           join uses the host of the invite link)
  --account-code <code>    Account code of the mirror (join, lists). Better: set the
                           environment variable SPISKI_ACCOUNT_CODE, or enter it when asked.
  --config <file>          MagicMirror configuration that create-account offers to update
                           (default: config/config.js of the MagicMirror this module is installed in)
`

/** The module lives in <MagicMirror>/modules/MMM-Spiski. */
const CONFIG_FILE = path.resolve(__dirname, "..", "..", "..", "config", "config.js")

/** An expected problem: shown without a stack trace. */
class CliError extends Error {}

async function readAccountCode(options) {
  let code = options["account-code"] ?? process.env.SPISKI_ACCOUNT_CODE
  if (!code) {
    if (!process.stdin.isTTY) throw new CliError("Account code missing: set SPISKI_ACCOUNT_CODE or pass --account-code.")
    const prompt = readline.createInterface({ input: process.stdin, output: process.stderr })
    code = await prompt.question("Account code of the mirror: ")
    prompt.close()
  }
  try {
    return { code, ...spiski.parseAccountCode(code) }
  } catch (error) {
    if (!(error instanceof spiski.AccountCodeError)) throw error
    const hints = {
      empty: "nothing entered",
      characters: "it contains characters that cannot occur in a code",
      length: "it must have 85 characters (17 groups of five)",
      version: "it was made by a newer version of Spiski",
      checksum: "the checksum does not match, most likely a typo",
    }
    throw new CliError(`This is not a valid account code: ${hints[error.reason]}.`)
  }
}

/** Asks a yes/no question. No answer (input closed) counts as no. */
async function confirm(question) {
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout })
  const closed = new Promise(resolve => prompt.once("close", () => resolve("")))
  const answer = await Promise.race([prompt.question(`${question} [y/N] `), closed])
  prompt.close()
  return ["y", "yes", "j", "ja"].includes(answer.trim().toLowerCase())
}

/** Tells what create-account found, before anything is created. */
function reportConfig(file, found) {
  if (found.state === "missing") {
    console.log(`No MagicMirror configuration found at ${file}.`)
    console.log("The account is created anyway. Add the configuration block below yourself.\n")
  } else if (found.state === "unusable") {
    console.log(`Found ${file}, but it cannot be changed automatically: ${found.reason}.`)
    console.log("The account is created anyway. Add the configuration block below yourself.\n")
  } else if (found.sections === 0) {
    console.log(`Found ${file}. It has no ${MODULE_NAME} section yet.\n`)
  } else {
    console.log(`Found ${file}. It already has ${sectionCount(found.sections)}.\n`)
  }
}

function sectionCount(count) {
  return count === 1 ? `one ${MODULE_NAME} section` : `${count} ${MODULE_NAME} sections`
}

/** Offers to put the new account into the configuration, and does it on a yes. */
async function offerConfigChange(file, apiUrl, accountCode) {
  // Look again: the account was created in between, and the first look is only a report.
  const found = inspectConfig(file)
  if (found.state !== "ok") return
  const adding = found.sections === 0
  console.log("")
  if (!adding) {
    console.log("Lists shared with the account used there so far show as unavailable until you share them with the new one.")
  }
  const question = adding
    ? `Add a ${MODULE_NAME} section with this account to ${file}?`
    : `Replace the account in ${found.sections === 1 ? "that section" : `those ${found.sections} sections`} with the new one?`
  if (!await confirm(question)) {
    console.log(`${file} was not changed.`)
    return
  }

  const values = { accountCode, apiUrl: apiUrl === DEFAULT_API_URL ? null : apiUrl, defaultApiUrl: DEFAULT_API_URL }
  try {
    const text = fs.readFileSync(file, "utf8")
    const changed = adding ? addSection(text, values) : replaceAccount(text, values).text
    const { backup, backupCreated } = writeConfig(file, changed)
    console.log(adding ? `Added the section to ${file}.` : `Replaced the account in ${file}.`)
    console.log(backupCreated
      ? `The previous version is in ${backup}.`
      : `${backup} exists already and was kept: it holds the version before the first change.`)
    console.log("Restart MagicMirror to apply the change.")
  } catch (error) {
    if (!(error instanceof ConfigEditError)) throw error
    console.log(`Could not change ${file}: ${error.message}. Add the configuration block above yourself.`)
  }
}

function configSnippet(apiUrl, accountCode, listIds) {
  const lines = ["{", "  module: \"MMM-Spiski\",", "  position: \"top_left\",", "  config: {", `    accountCode: "${accountCode}",`]
  if (apiUrl !== DEFAULT_API_URL) lines.push(`    apiUrl: "${apiUrl}",`)
  if (listIds.length > 0) lines.push(`    listIds: [${listIds.map(id => `"${id}"`).join(", ")}],`)
  lines.push("  },", "},")
  return lines.join("\n")
}

/** Loads the account's lists once, without polling or live updates. */
async function loadLists(apiUrl, accountCode) {
  const session = new AccountSession({ accountCode, apiUrl, live: false })
  await session.refresh()
  const snapshot = session.snapshot()
  if (snapshot.status !== "ok") {
    const reasons = {
      "network": "the server is not reachable",
      "key-mismatch": "the account code does not match the account on this server",
      "not-encrypted": "the account does not exist on this server (wrong --api-url?)",
    }
    throw new CliError(`Could not load the lists: ${reasons[snapshot.status] ?? snapshot.status}.`)
  }
  return snapshot.lists
}

function describeList(list) {
  const name = list.unreadable ? "(not readable)" : list.name
  const open = list.items.filter(item => !item.done).length
  const rights = Object.entries(list.permissions ?? {}).filter(([, allowed]) => allowed).map(([right]) => right)
  const access = list.role === "owner" ? "owner" : rights.length === 0 ? "read-only" : `may ${rights.join(", ")}`
  return `${list.id}  ${name}  (${open} open, ${access})`
}

async function createAccount(options) {
  const apiUrl = normalizeApiUrl(options["api-url"])
  const configFile = options.config ? path.resolve(options.config) : CONFIG_FILE
  const found = inspectConfig(configFile)
  reportConfig(configFile, found)

  const accountId = crypto.randomUUID()
  const key = crypto.randomBytes(spiski.KEY_LENGTH)
  const api = new SpiskiApi({ apiUrl, accountId })

  // A new account has no rows and goes straight to "encrypted".
  const status = await api.commitEncryption({
    clientId: crypto.randomUUID(),
    keyCheck: spiski.createKeyCheck(key, accountId),
  })
  if (status?.state !== "encrypted") throw new CliError(`The server did not set up the account (state: ${status?.state}).`)

  const code = spiski.encodeAccountCode(accountId, key)
  console.log(`Account created on ${apiUrl}.\n`)
  console.log(`Account code:\n\n  ${code}\n`)
  console.log("Treat it like a password: it gives access to every list shared with the mirror.")
  console.log("It cannot be recovered. If it gets lost, create a new account and share the lists again.\n")
  console.log("Next: in the Spiski app, share a list and untick all permissions (the mirror only reads),")
  console.log("then run:  npm run join -- \"<invite link>\"\n")
  console.log(`Configuration for config/config.js:\n\n${configSnippet(apiUrl, code, [])}`)
  if (found.state === "ok") await offerConfigChange(configFile, apiUrl, code)
}

async function join(options, positionals) {
  const input = positionals[0]
  if (!input) throw new CliError("Invite link missing. Put it in quotes: the part after # belongs to it.")
  const link = spiski.parseShareLink(input)
  if (!link) throw new CliError("This is not a Spiski invite link.")
  if (!link.listKey) {
    throw new CliError("The invite link is incomplete: the part after # (the list key) is missing.\nCopy the whole link and put it in quotes, or the shell cuts it off.")
  }
  const apiUrl = normalizeApiUrl(options["api-url"] ?? link.origin)
  const account = await readAccountCode(options)
  const api = new SpiskiApi({ apiUrl, accountId: account.accountId })

  let listId
  try {
    listId = await api.joinList(link.code, spiski.wrapListKey(account.key, link.listId, link.listKey))
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    const reasons = {
      404: "the invite is unknown, expired or was withdrawn",
      410: "the invite was already used by another account; create a new one in the app",
      429: "too many attempts, try again later",
    }
    const conflict = error.problem === "encryption-required"
      ? "the mirror's account does not exist on this server (wrong --api-url?), or the list owner has not set up encryption"
      : "the list or the account has reached its sharing limit"
    throw new CliError(`Could not join: ${reasons[error.status] ?? (error.status === 409 ? conflict : error.message)}.`)
  }
  if (listId !== link.listId) throw new CliError("The invite belongs to another list than its key: the link was put together wrongly.")

  const list = (await loadLists(apiUrl, account.code)).find(candidate => candidate.id === listId)
  console.log(`Joined on ${apiUrl}:\n\n  ${list ? describeList(list) : listId}\n`)
  if (list?.unreadable) console.log("Warning: the list name cannot be decrypted. The key in the link does not fit this list.\n")
  if (list && list.role !== "owner" && Object.values(list.permissions ?? {}).some(Boolean)) {
    console.log("Note: this invite allows changes. The mirror never writes, but its account code could.")
    console.log("For a read-only mirror, leave the list and share it again without permissions.\n")
  }
  console.log(`Add the id to listIds in config/config.js:\n\n  listIds: ["${listId}"],`)
  if (apiUrl !== DEFAULT_API_URL) console.log(`\nThis is not the default server, so the module also needs:\n\n  apiUrl: "${apiUrl}",`)
}

async function lists(options) {
  const apiUrl = normalizeApiUrl(options["api-url"])
  const account = await readAccountCode(options)
  const all = await loadLists(apiUrl, account.code)
  if (all.length === 0) {
    console.log(`No lists on ${apiUrl} yet. Share one with the mirror and run: npm run join -- "<invite link>"`)
    return
  }
  console.log(all.map(describeList).join("\n"))
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "api-url": { type: "string" },
      "account-code": { type: "string" },
      "config": { type: "string" },
      "help": { type: "boolean", short: "h" },
    },
  })
  const [command, ...rest] = positionals
  const commands = { "create-account": createAccount, join, lists }
  if (values.help || !command) {
    console.log(USAGE)
    return
  }
  if (!commands[command]) throw new CliError(`Unknown command "${command}".\n\n${USAGE}`)
  await commands[command](values, rest)
}

main().catch((error) => {
  const expected = error instanceof CliError || error instanceof ApiError || error.name === "NetworkError" || error.code?.startsWith?.("ERR_PARSE_ARGS")
  console.error(expected ? error.message : error)
  process.exitCode = 1
})
