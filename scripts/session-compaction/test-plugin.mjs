import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = process.env.SC_PLUGIN_DIR ?? path.resolve(here, "../../plugins/session-compaction")
const { createPlugin, parseThreshold, parseConfig, matchThreshold, limitInTokens, contextTokens } = await import(
  pathToFileURL(path.join(pluginDir, "index.js")).href
)

const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sc-plugin-"))
let counter = 0
const writeThresholds = (content) => {
  const file = path.join(base, `thresholds-${counter++}.json`)
  if (content !== null) fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content))
  return file
}

const MODEL = { providerID: "anthropic", id: "claude" }
const step = (sessionID, total) => ({ type: "session.step.ended", data: { sessionID, tokens: { input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } })

/**
 * Run a plugin on a fake ctx. `steps` are events or `{ advance: ms }` clock jumps, processed in order.
 * Resolves with what the plugin did.
 */
async function run({ file, steps, title = "some session", windowTokens = 100_000, sessionGet, modelList, compact } = {}) {
  let clock = 1_000_000
  const compactions = []
  const logs = []
  let finished
  const done = new Promise((resolve) => (finished = resolve))
  const ctx = {
    event: {
      subscribe: ({ types }) => {
        assert.deepEqual(types, ["session.step.ended"])
        return (async function* () {
          for (const item of steps) {
            if (item.advance) clock += item.advance
            else yield item
          }
          finished()
        })()
      },
    },
    session: {
      get: sessionGet ?? (async () => ({ title, model: MODEL })),
      compact: compact ?? (async (arg) => void compactions.push(arg)),
    },
    model: { list: modelList ?? (async () => [{ providerID: "anthropic", id: "claude", limit: { context: windowTokens, output: 1 } }]) },
  }
  const plugin = createPlugin({ now: () => clock, thresholdsFile: file, log: (m) => logs.push(m) })
  const cleanup = await plugin.setup(ctx)
  await done
  await new Promise((r) => setImmediate(r))
  if (typeof cleanup === "function") cleanup()
  return { compactions, logs }
}

test("parseThreshold accepts percent and token counts, rejects the rest", () => {
  assert.deepEqual(parseThreshold("40%"), { kind: "percent", value: 40 })
  assert.deepEqual(parseThreshold("12.5%"), { kind: "percent", value: 12.5 })
  assert.deepEqual(parseThreshold(120000), { kind: "tokens", value: 120000 })
  for (const bad of ["0%", "100%", "150%", "40", "abc", 0, -5, 1.5, null, undefined, {}]) assert.throws(() => parseThreshold(bad), /invalid threshold/)
})

test("parseConfig validates rules; one bad rule rejects the file", () => {
  const ok = parseConfig(JSON.stringify({ default: "60%", _comment: "x", rules: [{ match: { titleContains: "a" }, threshold: 5000 }] }))
  assert.equal(ok.rules.length, 1)
  assert.throws(() => parseConfig("not json"))
  assert.throws(() => parseConfig("[]"), /object/)
  assert.throws(() => parseConfig(JSON.stringify({ rules: "x" })), /array/)
  assert.throws(() => parseConfig(JSON.stringify({ rules: [{ match: {}, threshold: "40%" }] })), /match/)
  assert.throws(() => parseConfig(JSON.stringify({ rules: [{ match: { sessionId: "s" }, threshold: "bogus" }] })), /threshold/)
})

test("matchThreshold: first match wins, case-insensitive title, falls back to default", () => {
  const config = parseConfig(
    JSON.stringify({
      default: "60%",
      rules: [
        { match: { sessionId: "ses_1" }, threshold: "10%" },
        { match: { titleContains: "HomeBudget" }, threshold: "40%" },
        { match: { titleContains: "budget" }, threshold: "90%" },
      ],
    }),
  )
  assert.equal(matchThreshold(config, { sessionID: "ses_1", title: "homebudget" }).value, 10)
  assert.equal(matchThreshold(config, { sessionID: "ses_2", title: "my homebudget watch" }).value, 40)
  assert.equal(matchThreshold(config, { sessionID: "ses_3", title: "other" }).value, 60)
  assert.equal(matchThreshold(config, { sessionID: "ses_3" }).value, 60)
  assert.equal(matchThreshold({ rules: [] }, { sessionID: "x" }), undefined)
})

test("limitInTokens and contextTokens", () => {
  assert.equal(limitInTokens({ kind: "percent", value: 40 }, 200_000), 80_000)
  assert.equal(limitInTokens({ kind: "tokens", value: 7 }, undefined), 7)
  assert.equal(limitInTokens({ kind: "percent", value: 40 }, undefined), undefined)
  assert.equal(contextTokens({ input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } }), 15)
  assert.equal(contextTokens(undefined), 0)
})

test("requests one compaction when usage reaches the percentage threshold", async () => {
  const file = writeThresholds({ default: "60%", rules: [] })
  const { compactions, logs } = await run({ file, steps: [step("ses_a", 59_999), step("ses_a", 60_000)] })
  assert.deepEqual(compactions, [{ sessionID: "ses_a" }])
  assert.equal(logs.length, 1)
  assert.doesNotMatch(logs[0], /some session/) // no title/content in logs
})

test("absolute token rule by titleContains", async () => {
  const file = writeThresholds({ default: "90%", rules: [{ match: { titleContains: "homebudget" }, threshold: 5000 }] })
  const { compactions } = await run({ file, title: "homebudget watch", steps: [step("ses_b", 5000)] })
  assert.equal(compactions.length, 1)
})

test("debounce: no repeat while usage stays high, re-arms after a drop", async () => {
  const file = writeThresholds({ default: "50%" })
  const { compactions } = await run({
    file,
    steps: [step("s", 60_000), step("s", 70_000), step("s", 10_000), step("s", 55_000)],
  })
  assert.equal(compactions.length, 2)
})

test("debounce: cooldown allows a retry when usage never dropped", async () => {
  const file = writeThresholds({ default: "50%" })
  const { compactions } = await run({
    file,
    steps: [step("s", 60_000), { advance: 60_000 }, step("s", 61_000), { advance: 300_000 }, step("s", 62_000)],
  })
  assert.equal(compactions.length, 2)
})

test("sessions are tracked independently", async () => {
  const file = writeThresholds({ default: "50%" })
  const { compactions } = await run({ file, steps: [step("a", 60_000), step("b", 60_000)] })
  assert.deepEqual(compactions.map((c) => c.sessionID), ["a", "b"])
})

test("inert when the thresholds file is missing", async () => {
  const { compactions, logs } = await run({ file: writeThresholds(null), steps: [step("s", 99_000)] })
  assert.equal(compactions.length, 0)
  assert.equal(logs.length, 0)
})

test("inert and warns once when the thresholds file is invalid", async () => {
  const file = writeThresholds("{ broken")
  const { compactions, logs } = await run({ file, steps: [step("s", 99_000), { advance: 61_000 }, step("s", 99_000)] })
  assert.equal(compactions.length, 0)
  assert.equal(logs.length, 1)
})

test("a percentage is skipped when the window is unknown; token rules still work", async () => {
  const file = writeThresholds({ default: "10%", rules: [{ match: { sessionId: "tok" }, threshold: 100 }] })
  const { compactions } = await run({ file, modelList: async () => [], steps: [step("pct", 99_000), step("tok", 200)] })
  assert.deepEqual(compactions, [{ sessionID: "tok" }])
})

test("errors never escape: session.get, model.list and compact failing", async () => {
  const file = writeThresholds({ default: "50%", rules: [{ match: { sessionId: "x" }, threshold: 10 }] })
  const failing = await run({
    file,
    sessionGet: async () => {
      throw new Error("boom")
    },
    modelList: async () => {
      throw new Error("boom2")
    },
    steps: [step("x", 50), step("y", 99_000)],
    compact: async () => {
      throw new Error("boom3")
    },
  })
  assert.ok(failing.logs.length >= 1)
})

test("malformed events are ignored", async () => {
  const file = writeThresholds({ default: "50%" })
  const { compactions } = await run({ file, steps: [{}, { data: {} }, { data: { sessionID: 5 } }, step("ok", 60_000)] })
  assert.equal(compactions.length, 1)
})

test("setup does nothing on a context without the needed API (v1 / other)", async () => {
  const plugin = createPlugin({ thresholdsFile: writeThresholds({ default: "50%" }) })
  assert.equal(await plugin.setup({}), undefined)
  assert.equal(await plugin.setup(undefined), undefined)
})
