# session-compaction

OpenCode v2 directory plugin (`plugins/session-compaction/index.js`, auto-discovered like
`permission-model`; nothing to add to `opencode.json`). Compacts chosen sessions at
**per-session thresholds**, which the global `compaction` config cannot express.

## What it does

On every `session.step.ended` event it computes the session's context usage
(`input + output + reasoning + cache.read + cache.write` of that step, as the OpenCode UI
does), looks up the session's threshold and, when usage reaches it, calls
`ctx.session.compact({ sessionID })` once. Compaction runs at the next step boundary.

API used (OpenCode v2 server-plugin docs): `ctx.event.subscribe({ types })`,
`ctx.session.get` (title, model), `ctx.model.list()` (`limit.context` = window),
`ctx.session.compact`. It never reads message contents, writes files, runs commands or
touches the network, and logs only session IDs and numbers.

## Thresholds file

`/var/lib/jarvis/workspace/jarvis/compaction-thresholds.json` (override for tests:
`SC_THRESHOLDS_FILE`). Re-read at most every 60 s.

```json
{
  "_comment": "free text, ignored",
  "default": "60%",
  "rules": [
    { "match": { "sessionId": "ses_abc" }, "threshold": 120000 },
    { "match": { "titleContains": "homebudget" }, "threshold": "40%" }
  ]
}
```

- `threshold`: `"NN%"` (1–99, decimals allowed) of the model's context window, or a
  positive integer number of tokens.
- `match`: `sessionId` (exact) or `titleContains` (case-insensitive substring of the
  session title). First matching rule wins; otherwise `default`; no `default` = no
  threshold for unmatched sessions.
- A percentage needs the model's window from `ctx.model.list()`; if unknown it is skipped
  (token thresholds still work).

## Debounce

After a request the session is disarmed until a step reports usage **below** its threshold
(compaction worked; that step starts a new arming cycle). If usage never drops, at most
**one retry** is made per arming cycle, after a 5-minute cooldown. After the retry the session
stays disarmed until usage drops below the threshold again; one warning
(`giving up on compaction for <session>: <used> tokens >= limit <limit> after one retry`) is
logged. Per-session state is kept for at most 500 sessions (least recently seen is dropped).

## Inert and safe

Missing file (ENOENT) → does nothing, silently (so it is harmless on machines without the
file). Any other read error (EACCES, EISDIR, …), an invalid file (any bad rule rejects the
whole file) or an empty `SC_THRESHOLDS_FILE` → one warning on stderr (the empty override falls
back to the default path). Warnings are keyed by stage + message, so a later different failure
is still logged; at most 50 distinct warnings. Every error is caught; a session or tool call
is never affected.
Roll back: delete the file (inert at once, ≤ 60 s) or remove `plugins/session-compaction/`.

## Trust

The thresholds file lives in the agent-writable Jarvis workspace, so any agent can change the
policy. Impact is low: the worst case is more or fewer compactions (the plugin can only call
`compact`).

## Relation to the global `compaction` block

Global auto-compaction (`buffer` `"15%"`, documented floor: at least 16k tokens kept free)
starts at 85 % of the window only for windows ≥ ~107k tokens; on smaller windows the 16k floor
makes it start earlier. The plugin only requests *manual* compactions earlier than that;
thresholds above the automatic one are redundant.

## Tests

```bash
node --test scripts/session-compaction/
SC_PLUGIN_DIR=$TMPDIR/opencode-maint/sc-dev node --test scripts/session-compaction/   # test a copy
```

> Saving files under `plugins/` hot-reloads the OpenCode server; develop on a copy.
