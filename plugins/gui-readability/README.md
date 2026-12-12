# gui-readability

Two variants of the same readability styles for OpenCode (column width without limit,
Catppuccin colours for headings, emphasis, list markers and inline code):

| Variant | File | For |
|---|---|---|
| GUI plugin | `gui-experimental.cjs` | OpenCode Desktop (Electron app) |
| User stylesheet | `web-userstyle.css` | the web app in a browser tab |

The web app loads no GUI plugins (checked in OpenCode v2.4.1: it runs built-ins only, and
the server serves its UI from assets embedded in the binary), so the plugin does nothing
there. Use the stylesheet instead.

## Web app: steps

1. Install a user-style extension in the browser you open the web app with: **Stylus**
   (Chrome, Edge, Firefox). Safari has no Stylus; its own "Style sheet" setting (Settings >
   Advanced, in versions that still have it) takes a file, but it applies to every site, so
   Stylus is the better choice.
2. Open the web app and copy its address, for example `https://jarvis.home:4096`.
3. In Stylus choose **Write new style**.
4. Paste the whole content of `web-userstyle.css` into the editor.
5. Under **Applies to** choose **URLs starting with** and enter the address from step 2,
   so the style does not touch other sites.
6. Give the style a name (for example "OpenCode readability") and **Save**.
7. Reload the web app. Check:
   - the conversation column fills the window (Settings > General > Timeline > Width no
     longer limits it);
   - headings and bold text are orange, inline code is green, italic text is yellow (dark
     scheme; the light scheme uses the Catppuccin latte colours).
8. To cap the width instead of removing the limit, change `--container-session: none;` to
   a length such as `1600px` and save.

## Keeping the files in step

When the colours or the width in `gui-experimental.cjs` change, copy the same change to
`web-userstyle.css`, then paste the new content into Stylus (step 4) and save. The
stylesheet does not update itself.

## If the style has no effect

- The selectors rely on `data-color-scheme`, `data-component="markdown"`,
  `data-timeline-width` and the variable `--container-session` of the app (verified in
  v2.4.1). A newer OpenCode version may rename them: compare with
  `packages/ui/src/styles/tailwind/index.css` and the markdown components in the source.
- Check that the **Applies to** address matches the address in the browser's address bar
  (scheme, host and port).
