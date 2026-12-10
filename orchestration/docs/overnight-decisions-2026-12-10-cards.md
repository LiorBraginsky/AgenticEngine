# Agent decisions, 2026-12-10: UI redesign v1, WP6 (widget cards + approval card)

Lior approved redesign v1 (board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP, R-WGT) on
2026-12-10. Plan: project file `ui-board/redesign-plan.md`. Lane: light (from the approved plan,
agent-confirmed: no frozen surface, no capability file, no settings schema change).

- **Root cause of the invisible approval card (WGT-04).** The card's HTML said
  `color-scheme: light dark` and set no text colour, so in macOS dark mode its text was light; the
  host painted the iframe white. Fix: the card paints its own colours for both themes on a
  transparent page and takes the host theme (`hostContext.theme`, `host-context-changed`); the
  host gives the Engine's own card (`connector_id: "engine"`, reserved in the daemon) a transparent
  frame with the same `color-scheme`. **Third-party apps keep the opaque white frame**: an
  unstyled third-party document on a transparent frame would draw black text on dark glass.
  Follow-ups (not built): (a) a WKWebView spike on whether WebKit paints an opaque canvas behind
  an iframe whose colour scheme differs (CSS Color Adjust); if so, every frame could drop the
  fixed white and the `engine` special case could go; (b) the theme is read when a card mounts,
  so a card open while macOS switches appearance keeps its theme until the next card (the host
  sends no `host-context-changed` yet).
- **Buttons are "Deny" and "Allow once".** The board also shows "Always allow"; that is a
  persistent change to the approval gate (ADR-0022 policy), so it is NOT built here. Follow-up
  for Lior: decide whether "Always allow" per connector tool is wanted (heavy lane: policy store).
- **Close is a round × icon button** (aria-label "Close", Esc unchanged), as on the board. The
  picker keeps its labelled "× Cancel" (an action, not a dismissal).
- **Error card "Engine isn't running" + Restart Engine.** Shown when a turn fails with
  `NoConnectionError` (no socket to the daemon), for 12 s instead of 2 s. The button calls a new
  Tauri command `restart_daemon` (no arguments; returns starting | running | unavailable |
  failed). It only starts the bundled daemon when nothing listens on 127.0.0.1:7777 and no
  supervisor is already restarting it (an atomic `supervising` flag stops a double spawn); it
  never stops or kills anything. No capability file changed (app commands need none).
- **Unproven on a Mac (gate 1).** Gallery shots (Playwright, Chromium), light and dark: project
  files `ui-redesign/wp6-cards-light.png`, `wp6-cards-dark.png`. Lior should check live:
  1. A connector tool that asks for approval: the card is readable in light AND dark mode.
  2. Quit the daemon (`kill` it 6 times so the supervisor gives up, or run without it), ask
     something with the palette hidden: "Engine isn't running" appears; Restart Engine starts it.
  3. An MCP app card (weather example) still shows on its white frame with "via weather".
