/* eslint-disable @stylistic/no-tabs -- the fixtures are indented with tabs, like MagicMirror's own config.js */
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { test } = require("node:test")
const vm = require("node:vm")
const { ConfigEditError, addSection, inspectConfig, replaceAccount, writeConfig } = require("../lib/mm-config")

const CODE = "05QHR-6JE1C-F4YTM-TACZK-PZ0X5-T8000-820C2-0A1G7-104GM-2RC1M-70Y40-H289H-858P2-WC1J6-GV3GE-HW7TH-9P6ZW"
const OLD = "04000-00000-04004-00000-00000-00FZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZW5-K32S0"
const DEFAULT = "https://spiski.r3wald.net"
const STAGING = "https://spiski-dev.r3wald.net"

/** Shaped like MagicMirror's config.js.sample: tabs, comments, the export at the end. */
const sample = modules => `/* Config Sample
 *
 * modules: [ { module: "MMM-Spiski" } ]  <- only a comment
 */
let config = {
	address: "localhost",	// has a ] and a { in "strings": "}]"
	ipWhitelist: ["127.0.0.1", "::ffff:127.0.0.1", "::1"],
	language: "de",

	modules: [
${modules}
	]
};

/*************** DO NOT EDIT THE LINE BELOW ***************/
if (typeof module !== "undefined") { module.exports = config; }
`

const CLOCK = `		{
			module: "clock",
			position: "top_left"
		}`
const COMMENTED = `		// {
		// 	module: "MMM-Spiski",
		// 	config: { accountCode: "${OLD}" }
		// },`

/** Runs the configuration like MagicMirror does and returns the modules. */
function modulesOf(text) {
  const sandbox = { module: { exports: null } }
  vm.runInNewContext(text, sandbox)
  return JSON.parse(JSON.stringify(sandbox.module.exports.modules))
}

function inTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mmm-spiski-"))
  try {
    return run(path.join(dir, "config.js"))
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
}

test("inspect: missing file, broken file, file without modules, sections", () => {
  inTempDir((file) => {
    assert.deepEqual(inspectConfig(file), { state: "missing" })

    fs.writeFileSync(file, "let config = { modules: [ }")
    assert.equal(inspectConfig(file).state, "unusable")

    fs.writeFileSync(file, "let config = { language: \"de\" }")
    assert.deepEqual(inspectConfig(file), { state: "unusable", reason: "it has no \"modules: [ … ]\" list" })

    fs.writeFileSync(file, sample(`${CLOCK},\n${COMMENTED}`))
    assert.deepEqual(inspectConfig(file), { state: "ok", sections: 0 })

    fs.writeFileSync(file, sample(`${CLOCK},\n\t\t{ module: "MMM-Spiski" },\n\t\t{ module: 'MMM-Spiski', position: "top_right" },`))
    assert.deepEqual(inspectConfig(file), { state: "ok", sections: 2 })
  })
})

test("add: after a last module without trailing comma, in the file's indentation", () => {
  const before = sample(CLOCK)
  const after = addSection(before, { accountCode: CODE, apiUrl: null })
  assert.equal(after, before.replace(CLOCK, `${CLOCK},
		{
			module: "MMM-Spiski",
			position: "top_left",
			config: {
				accountCode: "${CODE}",
			},
		},`))
  assert.deepEqual(modulesOf(after), [
    { module: "clock", position: "top_left" },
    { module: "MMM-Spiski", position: "top_left", config: { accountCode: CODE } },
  ])
})

test("add: after a trailing comma and a comment, with a non-default server", () => {
  const before = sample(`${CLOCK}, // the clock\n${COMMENTED}`)
  const after = addSection(before, { accountCode: CODE, apiUrl: STAGING })
  assert.ok(after.includes(COMMENTED), "commented-out section is untouched")
  assert.ok(after.includes("// the clock"))
  assert.deepEqual(modulesOf(after)[1], { module: "MMM-Spiski", position: "top_left", config: { accountCode: CODE, apiUrl: STAGING } })
})

test("add: empty list, and a config indented with spaces", () => {
  const empty = addSection("let config = {\n\tmodules: []\n};\nif (typeof module !== \"undefined\") { module.exports = config; }\n", { accountCode: CODE, apiUrl: null })
  assert.deepEqual(modulesOf(empty), [{ module: "MMM-Spiski", position: "top_left", config: { accountCode: CODE } }])

  const spaces = "let config = {\n  modules: [\n    {\n      module: \"clock\",\n    },\n  ],\n};\nmodule.exports = config;\n"
  const after = addSection(spaces, { accountCode: CODE, apiUrl: null })
  assert.ok(after.includes(`\n    {\n      module: "MMM-Spiski",\n      position: "top_left",\n      config: {\n        accountCode: "${CODE}",\n      },\n    },\n  ],`))
  assert.equal(modulesOf(after).length, 2)
})

test("replace: only the account changes, in every section", () => {
  const sections = `${CLOCK},
		{
			module: "MMM-Spiski",
			position: "top_left",
			config: {
				accountCode: "${OLD}", // the mirror's account
				listIds: ["2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a01"],
				maxItems: 5
			}
		},
		{ module: "MMM-Spiski", position: "top_right", config: { showChecked: true, accountCode: '${OLD}' } },`
  const before = sample(sections)
  const result = replaceAccount(before, { accountCode: CODE, apiUrl: null, defaultApiUrl: DEFAULT })
  assert.equal(result.sections, 2)
  assert.equal(result.text, before.replace(`"${OLD}"`, `"${CODE}"`).replace(`'${OLD}'`, `"${CODE}"`))
  assert.deepEqual(modulesOf(result.text).slice(1), [
    { module: "MMM-Spiski", position: "top_left", config: { accountCode: CODE, listIds: ["2b0e0b0c-9d1e-4d57-8f0e-1c3b9a6f4a01"], maxItems: 5 } },
    { module: "MMM-Spiski", position: "top_right", config: { showChecked: true, accountCode: CODE } },
  ])
})

test("replace: sections without an account or without config get one", () => {
  const sections = `		{
			module: "MMM-Spiski",
			position: "top_left",
			config: {
				listIds: [],
			},
		},
		{
			module: "MMM-Spiski",
			position: "top_right"
		},
		{ module: "MMM-Spiski", config: {} },
		{ module: "MMM-Spiski" }`
  const result = replaceAccount(sample(sections), { accountCode: CODE, apiUrl: null, defaultApiUrl: DEFAULT })
  assert.ok(result.text.includes(`\t\t\tconfig: {\n\t\t\t\taccountCode: "${CODE}",\n\t\t\t\tlistIds: [],`))
  assert.ok(result.text.includes(`\t\t\tposition: "top_right",\n\t\t\tconfig: {\n\t\t\t\taccountCode: "${CODE}",\n\t\t\t},\n\t\t},`))
  assert.deepEqual(modulesOf(result.text), [
    { module: "MMM-Spiski", position: "top_left", config: { accountCode: CODE, listIds: [] } },
    { module: "MMM-Spiski", position: "top_right", config: { accountCode: CODE } },
    { module: "MMM-Spiski", config: { accountCode: CODE } },
    { module: "MMM-Spiski", config: { accountCode: CODE } },
  ])
})

test("replace: the server follows the new account", () => {
  const section = url => sample(`		{
			module: "MMM-Spiski",
			config: {
				accountCode: "${OLD}",${url ? `\n\t\t\t\tapiUrl: "${url}",` : ""}
			},
		},`)
  const config = (text, apiUrl) => modulesOf(replaceAccount(text, { accountCode: CODE, apiUrl, defaultApiUrl: DEFAULT }).text)[0].config

  // New account on staging: every section must point there.
  assert.deepEqual(config(section(null), STAGING), { accountCode: CODE, apiUrl: STAGING })
  assert.deepEqual(config(section(DEFAULT), STAGING), { accountCode: CODE, apiUrl: STAGING })
  // New account on the default server: a section must not keep pointing at staging.
  assert.deepEqual(config(section(STAGING), null), { accountCode: CODE, apiUrl: DEFAULT })
  assert.deepEqual(config(section(null), null), { accountCode: CODE })
})

test("refuses what it cannot edit safely", () => {
  assert.throws(() => replaceAccount(sample(CLOCK), { accountCode: CODE, apiUrl: null, defaultApiUrl: DEFAULT }), ConfigEditError)
  assert.throws(() => addSection("let config = { language: \"de\" }", { accountCode: CODE, apiUrl: null }), ConfigEditError)
  const computed = sample("\t\t{ module: \"MMM-Spiski\", config: spiskiConfig },")
  assert.throws(() => replaceAccount(computed, { accountCode: CODE, apiUrl: null, defaultApiUrl: DEFAULT }), ConfigEditError)
})

test("write: copies to config.js.original once and keeps that copy", () => {
  inTempDir((file) => {
    const original = sample(CLOCK)
    fs.writeFileSync(file, original)

    const first = addSection(original, { accountCode: OLD, apiUrl: null })
    assert.deepEqual(writeConfig(file, first), { backup: `${file}.original`, backupCreated: true })
    assert.equal(fs.readFileSync(file, "utf8"), first)
    assert.equal(fs.readFileSync(`${file}.original`, "utf8"), original)

    const second = replaceAccount(first, { accountCode: CODE, apiUrl: null, defaultApiUrl: DEFAULT }).text
    assert.deepEqual(writeConfig(file, second), { backup: `${file}.original`, backupCreated: false })
    assert.equal(fs.readFileSync(file, "utf8"), second)
    assert.equal(fs.readFileSync(`${file}.original`, "utf8"), original)
  })
})
