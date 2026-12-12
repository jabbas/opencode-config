"use strict"

const { Plugin, Style } = require("@opencode/plugin/gui")

// Width limit of the conversation column and the composer. The app's own setting
// (Settings > General > Timeline > Width) tops out at 1000px and sets the
// --container-session variable that this overrides. "none" removes the limit, so
// the column always fills the window; use a length such as "1600px" to cap it.
const SESSION_WIDTH = "none"

// Colours follow the TUI theme catppuccin-frappe (dark) and catppuccin-latte (light).
const css = `
html:root[data-timeline-width] {
  --container-session: ${SESSION_WIDTH};
}

html:root[data-color-scheme="dark"] {
  --gr-heading: #ef9f76;
  --gr-code: #a6d189;
  --gr-emphasis: #e5c890;
  --gr-marker: #8caaee;
}

html:root[data-color-scheme="light"] {
  --gr-heading: #fe640b;
  --gr-code: #40a02b;
  --gr-emphasis: #df8e1d;
  --gr-marker: #1e66f5;
}

html:root [data-component="markdown"] :is(h1, h2, h3, h4, h5, h6, strong, b) {
  color: var(--gr-heading);
}

html:root [data-component="markdown"] em {
  color: var(--gr-emphasis);
}

html:root [data-component="markdown"] li::marker {
  color: var(--gr-marker);
}

html:root [data-component="markdown"] :not(pre, a) > code {
  color: var(--gr-code);
  --markdown-inline-code-path-color: var(--gr-code);
}

html:root [data-component="reasoning-part"] [data-component="markdown"] :is(h4, h5, h6, strong, b) {
  color: inherit;
}
`

const definition = Plugin.define({
  setup(ctx) {
    ctx.add(Style, css)
  },
})

exports.__esModule = true
exports.default = definition
