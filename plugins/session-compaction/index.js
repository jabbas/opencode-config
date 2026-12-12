/**
 * session-compaction — OpenCode v2 directory plugin (dependency-free ESM).
 *
 * Requests ONE compaction for a session once its context usage reaches a per-session threshold
 * (share of the model's context window, or absolute tokens). The global `compaction` config only
 * knows one `buffer` for every session; this plugin lets chosen sessions compact earlier.
 *
 * Wiring (all documented v2 server-plugin API):
 *  - ctx.event.subscribe({ types: ["session.step.ended"] })  -> event.data.{sessionID, tokens}
 *  - ctx.session.get({ sessionID })                          -> title, model {providerID, id}
 *  - ctx.model.list()                                        -> model.limit.context (window size)
 *  - ctx.session.compact({ sessionID })                      -> the ONLY mutation
 *
 * Inert + safe: thresholds file missing/unreadable/invalid -> nothing happens. Every error is caught
 * and logged once; message contents are never read or logged. Spec/README: ./README.md.
 *
 * Test/ops env override: SC_THRESHOLDS_FILE.
 */
import fs from "node:fs"

export const DEFAULT_THRESHOLDS_FILE = "/var/lib/jarvis/workspace/jarvis/compaction-thresholds.json"
const CONFIG_TTL_MS = 60_000
const SESSION_TTL_MS = 60_000
const MODEL_TTL_MS = 300_000
const COOLDOWN_MS = 300_000
const MAX_SESSIONS = 500
const MAX_WARNINGS = 50

/**
 * Parse one threshold value.
 * @param {unknown} value `"NN%"` (1..99, decimals allowed) or a positive integer token count
 * @returns {{kind: "percent", value: number} | {kind: "tokens", value: number}}
 * @throws {Error} when the value is neither a valid percentage nor a positive integer
 */
export function parseThreshold(value) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return { kind: "tokens", value }
  if (typeof value === "string") {
    const m = /^(\d{1,2}(?:\.\d+)?)%$/.exec(value)
    const percent = m ? Number(m[1]) : NaN
    if (percent >= 1 && percent < 100) return { kind: "percent", value: percent }
  }
  throw new Error(`invalid threshold ${JSON.stringify(value)}`)
}

/**
 * Parse and validate the thresholds file text.
 * @param {string} text file contents (JSON)
 * @returns {{default: object, rules: Array<{match: object, threshold: object}>}} parsed config
 * @throws {Error} when the JSON or any rule is invalid (the whole file is then rejected)
 */
export function parseConfig(text) {
  const raw = JSON.parse(text)
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("top level must be an object")
  if (raw.rules !== undefined && !Array.isArray(raw.rules)) throw new Error("rules must be an array")
  const rules = (raw.rules ?? []).map((rule, i) => {
    const match = rule?.match
    const hasId = typeof match?.sessionId === "string" && match.sessionId !== ""
    const hasTitle = typeof match?.titleContains === "string" && match.titleContains !== ""
    if (!hasId && !hasTitle) throw new Error(`rules[${i}].match needs sessionId or titleContains`)
    return { match, threshold: parseThreshold(rule.threshold) }
  })
  return { default: raw.default === undefined ? undefined : parseThreshold(raw.default), rules }
}

/**
 * First matching rule wins; otherwise the default (may be undefined = no threshold).
 * @param {{default?: object, rules: Array<{match: object, threshold: object}>}} config parsed config
 * @param {{sessionID: string, title?: string}} session session identity
 * @returns {object | undefined} parsed threshold
 */
export function matchThreshold(config, session) {
  const title = (session.title ?? "").toLowerCase()
  for (const rule of config.rules) {
    if (rule.match.sessionId !== undefined && rule.match.sessionId === session.sessionID) return rule.threshold
    if (rule.match.titleContains !== undefined && title.includes(rule.match.titleContains.toLowerCase())) return rule.threshold
  }
  return config.default
}

/**
 * Convert a threshold to an absolute token limit.
 * @param {object} threshold parsed threshold
 * @param {number | undefined} windowTokens model context window, when known
 * @returns {number | undefined} token limit, or undefined when a percentage cannot be resolved
 */
export function limitInTokens(threshold, windowTokens) {
  if (threshold.kind === "tokens") return threshold.value
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return undefined
  return Math.floor((windowTokens * threshold.value) / 100)
}

/**
 * Context size of a step, counted like the OpenCode UI does.
 * @param {object} tokens TokenUsage.Info: {input, output, reasoning, cache: {read, write}}
 * @returns {number} tokens occupying the context window
 */
export function contextTokens(tokens) {
  const n = (v) => (Number.isFinite(v) ? v : 0)
  return n(tokens?.input) + n(tokens?.output) + n(tokens?.reasoning) + n(tokens?.cache?.read) + n(tokens?.cache?.write)
}

/**
 * Create the plugin. `deps` exist for tests.
 * @param {{now?: () => number, thresholdsFile?: string, maxSessions?: number, log?: (msg: string) => void}} deps overrides
 * @returns {{id: string, setup: (ctx: object) => Promise<Function | undefined>}} plugin module
 */
export function createPlugin(deps = {}) {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((msg) => console.error(`[session-compaction] ${msg}`))

  async function setup(ctx) {
    if (typeof ctx?.event?.subscribe !== "function" || typeof ctx?.session?.compact !== "function") return undefined

    const maxSessions = deps.maxSessions ?? MAX_SESSIONS
    const warned = new Set()
    let suppressionAnnounced = false
    /** Log a warning once per (stage, message); at most MAX_WARNINGS distinct ones. */
    const warnOnce = (stage, msg) => {
      const key = `${stage}: ${msg}`
      if (warned.has(key)) return
      if (warned.size >= MAX_WARNINGS) {
        if (!suppressionAnnounced) log("further distinct warnings suppressed")
        suppressionAnnounced = true
        return
      }
      warned.add(key)
      log(key)
    }
    /** Insert/refresh a key and evict the least recently seen entries beyond maxSessions. */
    const remember = (map, key, value) => {
      map.delete(key)
      map.set(key, value)
      while (map.size > maxSessions) map.delete(map.keys().next().value)
    }

    const fromEnv = process.env.SC_THRESHOLDS_FILE
    if (deps.thresholdsFile === undefined && fromEnv === "") warnOnce("config", "SC_THRESHOLDS_FILE is set but empty, using the default thresholds file")
    const file = deps.thresholdsFile ?? (fromEnv ? fromEnv : DEFAULT_THRESHOLDS_FILE)
    let config
    let configAt = -Infinity
    const getConfig = () => {
      const t = now()
      if (t - configAt < CONFIG_TTL_MS) return config
      configAt = t
      let text
      try {
        text = fs.readFileSync(file, "utf8")
      } catch (err) {
        config = undefined // inert; a missing file is expected (e.g. on the Mac) and stays silent
        if (err?.code !== "ENOENT") warnOnce("config-read", `cannot read thresholds file ${file}, plugin inert: ${err?.code ?? err?.message ?? err}`)
        return config
      }
      try {
        config = parseConfig(text)
      } catch (err) {
        config = undefined
        warnOnce("config-parse", `thresholds file ${file} is invalid, plugin inert: ${err?.message ?? err}`)
      }
      return config
    }

    const sessionCache = new Map() // sessionID -> { at, info }
    const getSessionInfo = async (sessionID) => {
      const hit = sessionCache.get(sessionID)
      if (hit && now() - hit.at < SESSION_TTL_MS) return hit.info
      let info
      try {
        info = await ctx.session.get({ sessionID })
      } catch (err) {
        warnOnce("session.get", `failed: ${err?.message ?? err}`)
      }
      remember(sessionCache, sessionID, { at: now(), info })
      return info
    }

    let models
    let modelsAt = -Infinity
    const getWindow = async (model) => {
      if (!model) return undefined
      if (now() - modelsAt >= MODEL_TTL_MS) {
        modelsAt = now()
        try {
          const listed = await ctx.model.list()
          models = Array.isArray(listed) ? listed : listed?.data
        } catch (err) {
          models = undefined
          warnOnce("model.list", `failed, percentage thresholds skipped: ${err?.message ?? err}`)
        }
      }
      const found = (Array.isArray(models) ? models : []).find((m) => m?.providerID === model.providerID && (m?.id === model.id || m?.modelID === model.id))
      return found?.limit?.context
    }

    const states = new Map() // sessionID -> { armed, retried, gaveUp, lastRequestAt }

    async function handle(event) {
      const data = event?.data
      const sessionID = data?.sessionID
      if (typeof sessionID !== "string") return
      const active = getConfig()
      if (!active) return

      const info = await getSessionInfo(sessionID)
      const threshold = matchThreshold(active, { sessionID, title: info?.title })
      if (!threshold) return
      const windowTokens = threshold.kind === "percent" ? await getWindow(info?.model) : undefined
      const limit = limitInTokens(threshold, windowTokens)
      if (limit === undefined) {
        warnOnce("window", "context window unknown, percentage thresholds skipped for sessions on that model")
        return
      }

      const used = contextTokens(data.tokens)
      const state = states.get(sessionID) ?? { armed: true, retried: false, gaveUp: false, lastRequestAt: -Infinity }
      remember(states, sessionID, state)
      if (used < limit) {
        // usage dropped (compaction worked) -> start a new arming cycle
        state.armed = true
        state.retried = false
        state.gaveUp = false
        return
      }
      if (!state.armed) {
        if (now() - state.lastRequestAt < COOLDOWN_MS) return
        if (state.retried) {
          // at most ONE retry per arming cycle; stay disarmed until usage drops below the threshold
          if (!state.gaveUp) {
            state.gaveUp = true
            log(`giving up on compaction for ${sessionID}: ${used} tokens >= limit ${limit} after one retry`)
          }
          return
        }
        state.retried = true
      }

      state.armed = false
      state.lastRequestAt = now()
      try {
        await ctx.session.compact({ sessionID })
        log(`requested compaction for ${sessionID}: ${used} tokens >= limit ${limit}`)
      } catch (err) {
        warnOnce("session.compact", `failed: ${err?.message ?? err}`)
      }
    }

    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.step.ended"], signal: controller.signal })) {
          try {
            await handle(event)
          } catch (err) {
            warnOnce("event", `handling failed: ${err?.message ?? err}`)
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) warnOnce("stream", `ended: ${err?.message ?? err}`)
      }
    })()

    return () => controller.abort()
  }

  return { id: "session-compaction", setup }
}

export default createPlugin()
