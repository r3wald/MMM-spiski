/**
 * Reads and edits MagicMirror's config/config.js for the setup command.
 *
 * config.js is JavaScript, not JSON, so it is edited as text: a small
 * tokenizer finds the `modules` array and the MMM-Spiski sections in it, and
 * only the affected spots change. Comments, formatting and everything else
 * stay as they are. A result that is no longer valid JavaScript is refused.
 */
const fs = require("node:fs")
const vm = require("node:vm")

const MODULE_NAME = "MMM-Spiski"
const BACKUP_SUFFIX = ".original"

/** The file cannot be edited automatically; the message says why. */
class ConfigEditError extends Error {}

/** Splits JavaScript into the tokens that matter here, skipping comments. */
function tokenize(text) {
  const tokens = []
  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (/\s/.test(char)) {
      i++
    } else if (char === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i)
      i = end < 0 ? text.length : end
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      i = end < 0 ? text.length : end + 2
    } else if (char === "\"" || char === "'" || char === "`") {
      let end = i + 1
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1
      tokens.push({ type: "string", value: text.slice(i + 1, end), start: i, end: Math.min(end + 1, text.length) })
      i = end + 1
    } else if ("{}[](),:".includes(char)) {
      tokens.push({ type: char, start: i, end: i + 1 })
      i++
    } else {
      let end = i + 1
      while (end < text.length && !/[\s{}[\](),:"'`]/.test(text[end]) && !(text[end] === "/" && "/*".includes(text[end + 1]))) end++
      tokens.push({ type: "word", value: text.slice(i, end), start: i, end })
      i = end
    }
  }
  return tokens
}

const OPENING = "{[("
const CLOSING = "}])"

/** Index of the token that closes the bracket at `open`. */
function closingIndex(tokens, open) {
  let depth = 0
  for (let i = open; i < tokens.length; i++) {
    if (OPENING.includes(tokens[i].type)) depth++
    if (CLOSING.includes(tokens[i].type) && --depth === 0) return i
  }
  throw new ConfigEditError("it has an unclosed bracket")
}

/** Direct properties of the object whose `{` is at token index `open`. */
function properties(tokens, open) {
  const close = closingIndex(tokens, open)
  const props = []
  let i = open + 1
  while (i < close) {
    const key = tokens[i]
    const isProperty = (key.type === "word" || key.type === "string") && tokens[i + 1]?.type === ":"
    // The value runs up to the next comma on this level.
    let end = i
    while (end < close && tokens[end].type !== ",") end = OPENING.includes(tokens[end].type) ? closingIndex(tokens, end) + 1 : end + 1
    if (isProperty && end > i + 2) props.push({ key: key.value, first: i + 2, last: end - 1 })
    i = end + 1
  }
  return { close, props }
}

/** Leading whitespace of the line that contains `position`. */
function lineIndent(text, position) {
  const lineStart = text.lastIndexOf("\n", position - 1) + 1
  return /^[ \t]*/.exec(text.slice(lineStart, position))[0]
}

/** True if only whitespace precedes `position` on its line. */
function startsLine(text, position) {
  const lineStart = text.lastIndexOf("\n", position - 1) + 1
  return text.slice(lineStart, position).trim() === ""
}

function indentUnit(inner, outer) {
  if (inner.includes("\t")) return "\t"
  return " ".repeat(inner.length > outer.length ? inner.length - outer.length : 2)
}

function analyze(text) {
  const tokens = tokenize(text)
  const at = tokens.findIndex((token, i) =>
    (token.type === "word" || token.type === "string") && token.value === "modules" && tokens[i + 1]?.type === ":" && tokens[i + 2]?.type === "[")
  if (at < 0) throw new ConfigEditError("it has no \"modules: [ … ]\" list")
  const open = at + 2
  const close = closingIndex(tokens, open)

  const elements = []
  for (let i = open + 1; i < close; i++) {
    if (tokens[i].type === "{") {
      const object = { open: i, ...properties(tokens, i) }
      elements.push(object)
      i = object.close
    } else if (OPENING.includes(tokens[i].type)) {
      i = closingIndex(tokens, i)
    }
  }
  const sections = elements.filter(element => element.props.some(prop =>
    prop.key === "module" && prop.first === prop.last && tokens[prop.first].type === "string" && tokens[prop.first].value === MODULE_NAME))
  return { tokens, open, close, elements, sections }
}

function compiles(text) {
  try {
    new vm.Script(text)
    return true
  } catch {
    return false
  }
}

/**
 * What the setup command needs to know about the configuration:
 * `missing`, `unusable` (with `reason`), or `ok` with the number of
 * MMM-Spiski sections.
 */
function inspectConfig(file) {
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return { state: "missing" }
    return { state: "unusable", reason: `it cannot be read (${error.code})` }
  }
  if (!compiles(text)) return { state: "unusable", reason: "it is not valid JavaScript" }
  try {
    return { state: "ok", sections: analyze(text).sections.length }
  } catch (error) {
    if (!(error instanceof ConfigEditError)) throw error
    return { state: "unusable", reason: error.message }
  }
}

/** Sets string properties of an object: replaces existing ones, inserts the rest. */
function setProperties(text, tokens, open, values, edits) {
  const { props } = properties(tokens, open)
  const missing = []
  for (const [key, value] of Object.entries(values)) {
    const prop = props.find(candidate => candidate.key === key)
    if (prop) edits.push({ start: tokens[prop.first].start, end: tokens[prop.last].end, text: JSON.stringify(value) })
    else missing.push(`${key}: ${JSON.stringify(value)},`)
  }
  if (missing.length === 0) return

  const position = tokens[open].end
  const firstKey = props.length > 0 ? tokens[props[0].first - 2].start : -1
  if (firstKey >= 0 && startsLine(text, firstKey)) {
    const indent = lineIndent(text, firstKey)
    edits.push({ start: position, end: position, text: missing.map(line => `\n${indent}${line}`).join("") })
  } else {
    edits.push({ start: position, end: position, text: ` ${missing.join(" ")}${props.length === 0 ? " " : ""}` })
  }
}

function applyEdits(text, edits) {
  let result = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  }
  if (!compiles(result)) throw new ConfigEditError("the change would not leave valid JavaScript behind")
  return result
}

/** Appends a new MMM-Spiski section to the `modules` list. */
function addSection(text, { accountCode, apiUrl }) {
  const { tokens, open, close, elements } = analyze(text)
  const closeIndent = lineIndent(text, tokens[close].start)
  const first = elements[0] && startsLine(text, tokens[elements[0].open].start) ? lineIndent(text, tokens[elements[0].open].start) : null
  const unit = first === null ? (closeIndent.includes("\t") ? "\t" : "  ") : indentUnit(first, closeIndent)
  const indent = first ?? closeIndent + unit

  const lines = [
    `${indent}{`,
    `${indent}${unit}module: ${JSON.stringify(MODULE_NAME)},`,
    `${indent}${unit}position: "top_left",`,
    `${indent}${unit}config: {`,
    `${indent}${unit}${unit}accountCode: ${JSON.stringify(accountCode)},`,
  ]
  if (apiUrl) lines.push(`${indent}${unit}${unit}apiUrl: ${JSON.stringify(apiUrl)},`)
  lines.push(`${indent}${unit}},`, `${indent}},`)

  const last = tokens[close - 1]
  const empty = close - 1 === open
  const needsComma = !empty && last.type !== ","
  const insertion = `${needsComma ? "," : ""}\n${lines.join("\n")}${empty ? `\n${closeIndent}` : ""}`
  return applyEdits(text, [{ start: last.end, end: last.end, text: insertion }])
}

/**
 * Puts the account into every MMM-Spiski section. `apiUrl` null means the
 * default server: an existing apiUrl is then set to `defaultApiUrl`, so no
 * section keeps pointing the new account at another server.
 */
function replaceAccount(text, { accountCode, apiUrl, defaultApiUrl }) {
  const { tokens, sections } = analyze(text)
  if (sections.length === 0) throw new ConfigEditError(`it has no ${MODULE_NAME} section`)
  const edits = []
  for (const section of sections) {
    const config = section.props.find(prop => prop.key === "config")
    if (config && tokens[config.first].type === "{") {
      const hasApiUrl = properties(tokens, config.first).props.some(prop => prop.key === "apiUrl")
      const values = { accountCode }
      if (apiUrl || hasApiUrl) values.apiUrl = apiUrl ?? defaultApiUrl
      setProperties(text, tokens, config.first, values, edits)
    } else if (config) {
      throw new ConfigEditError(`the config of a ${MODULE_NAME} section is not a plain object`)
    } else {
      const inner = [`accountCode: ${JSON.stringify(accountCode)},`]
      if (apiUrl) inner.push(`apiUrl: ${JSON.stringify(apiUrl)},`)
      const last = tokens[section.close - 1]
      const comma = last.type === "," || last.type === "{" ? "" : ","
      const firstKey = section.props.length > 0 ? tokens[section.props[0].first - 2].start : -1
      if (firstKey >= 0 && startsLine(text, firstKey)) {
        const indent = lineIndent(text, firstKey)
        const unit = indentUnit(indent, lineIndent(text, tokens[section.close].start))
        const block = [`${indent}config: {`, ...inner.map(line => `${indent}${unit}${line}`), `${indent}},`]
        edits.push({ start: last.end, end: last.end, text: `${comma}\n${block.join("\n")}` })
      } else {
        edits.push({ start: last.end, end: last.end, text: `${comma} config: { ${inner.join(" ")} }` })
      }
    }
  }
  return { text: applyEdits(text, edits), sections: sections.length }
}

/**
 * Writes the changed configuration. Before that, the current file is copied
 * to config.js.original, unless that copy exists already: it then holds the
 * state before the first change and is kept.
 */
function writeConfig(file, text) {
  const backup = `${file}${BACKUP_SUFFIX}`
  let backupCreated = true
  try {
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
  } catch (error) {
    if (error.code !== "EEXIST") throw error
    backupCreated = false
  }
  fs.writeFileSync(file, text)
  return { backup, backupCreated }
}

module.exports = { MODULE_NAME, ConfigEditError, inspectConfig, addSection, replaceAccount, writeConfig }
