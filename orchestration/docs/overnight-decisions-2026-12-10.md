# Agent decisions, 2026-12-10 (Lior away)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

## Voice

- **Voice on/off moved into Settings (light lane, agent-chosen).** `settings.json` gets
  `voice.enabled` (default `false`, so nothing changes until Lior turns it on). The daemon reads
  it at start through the existing settings-under-env layer as `AGENTIC_VOICE=1`; an
  `AGENTIC_VOICE` in the environment still wins. Why: a Finder-launched `.app` cannot set env
  vars, and the packaging thread already ships the worker script and `uv` path (PR 176). The
  Settings window shows it as "Voice conversation: Off/On" in the Voice section; it takes effect
  on restart. Not new sensitive data: one boolean preference.
  **Lior should check:** in the built app, Settings → Voice → On, Save, quit and reopen Engine,
  then click the mic. Unproven live (gate 1).
- **PR 164's squash title still says "Russian language id".** The word-list language id it named
  was removed before the merge (Lior's ruling: no per-language workarounds); only the title was
  stale. Nothing to undo.

## UI redesign v1, WP6 (widget cards + approval card), PR 186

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
- **Known gap:** if the bundled daemon is alive but hangs before it listens, Restart Engine
  says "starting" (a supervisor is watching it) and cannot help; quitting the app can.
- **Unproven on a Mac (gate 1).** Gallery shots (Playwright, Chromium), light and dark: project
  files `ui-redesign/wp6-cards-light.png`, `wp6-cards-dark.png`. Lior should check live:
  1. A connector tool that asks for approval: the card is readable in light AND dark mode.
  2. Quit the daemon (`kill` it 6 times so the supervisor gives up, or run without it), ask
     something with the palette hidden: "Engine isn't running" appears; Restart Engine starts it.
  3. An MCP app card (weather example) still shows on its white frame with "via weather".

## "Always allow" on the approval card (heavy lane, agent-chosen), PR 196

Lior approved adding the button (2026-12-10 13:34, "додавати"). Spec
`orchestration/docs/specs/approval-always-allow.md`, `status: accepted-by-agent`; a fresh-agent
pre-mortem raised 2 blockers, both folded into the spec (save only after the call ran; ADR-0022
§5 reconciliation).

- **What it does:** runs the call exactly like Allow once, and only if it ran saves `auto` for
  that ONE tool of that connector, in the existing per-tool override that Settings → Connectors
  writes. A tool that answers with an error (isError) saves nothing. No new kind of stored data. Never turns `off` into `auto`; a re-created connector or a
  failed write saves nothing. A spoken "yes" stays allow-once.
- **ADR-0022 §5:** a user-set `auto` is a standing approval for that tool with any arguments,
  until revoked (D5 already allowed it from Settings); §5's per-item approval holds for every
  other tool.
- **Deviation from the board:** Allow once stays the primary (rightmost) button; the board showed
  Always allow as primary. The permanent choice should not be the default.
- **Known limits:** a tool literally named `__proto__` loses its override on restart (the
  connectors.json loader drops that key; fail-safe, it asks again). A turn already running keeps
  its policy snapshot.
- **Lior should check live:** Notion tool asks → Always allow → it runs; ask again → no card;
  Settings → Connectors shows that tool as Auto; set Ask first → the card returns.

## PR 199: hotkey fixes after Lior's live test (afternoon)

Lane: **light**, agent-chosen. Heavy-lane criterion considered: the hotkey grammar is shared by the
daemon schema (validates and writes settings.json), the overlay recorder (produces accelerators) and
the shell (reads the file and registers). Judged light because the change only widens that grammar:
anything valid before stays valid. Gate 2 note: the shared runtime state is settings.json `hotkeys`,
`usage` and `voice.enabled`, written by the daemon and read by hotkeys.rs on start and on every
Settings save (`apply_hotkeys`). Producer → consumer: store.test.ts writes a bare `PageUp` into the fixture
that hotkeys.rs reads and parses. The Rust half runs only under `cargo test`, and CI runs only
`cargo check`/`clippy`, so it is **unproven in CI**. Adding `cargo test` to CI is a `.github/`
change and Lior's call. Bare keys are allowed for the voice hotkey only (the palette hotkey is
bound in every mode and always needs ⌘/⌃/⌥).

| Decision | Why | What Lior should check |
| --- | --- | --- |
| The palette hotkey (⌘⇧Space) is bound in every `usage` mode. | His settings.json had `usage: "voice"`, so the shell released ⌘⇧Space. ⌥⇧Space registered but never fired, so nothing opened. A registration that succeeds but never fires can't be detected, so the way in is never released. | Settings → General → Use = Voice only: ⌘⇧Space still opens the palette. |
| The voice hotkey is bound only while voice is on. | The default is now a bare PageUp, which must not be taken from every app for a feature that is off. | With voice off, PageUp scrolls normally. |
| The shortcut recorder listens on the document (capture phase). | WebKit on macOS does not focus a clicked `<button>`, so its own keydown never fired. | Click a shortcut, press keys: it changes. |
| The voice default is **PageUp**. PageUp, PageDown and F1–F20 may be used with no modifier. | Lior asked for PageUp. | PageUp (fn+↑ on a MacBook) starts voice. **Unproven on macOS**: that a bare PageUp registers globally and that fn+↑ fires it. |
| The quick setup card offers "use the saved key" when the Keychain already has it. | The card asked for the Anthropic key again although it was saved. | Settings → Model → Claude: one click, no paste. |

A settings.json that already names its hotkeys keeps them. One without `hotkeys` gets PageUp.
`scripts/reset-engine.sh` was run on Lior's Mac with his approval (everything except API keys; a
backup is in `~/agentic-engine-backup-2026-12-10`).

## Reset Engine in Settings (heavy lane, PR after 199)

- **Decision:** Settings → About → "Reset Engine…" (two-step confirm) calls the shell command
  `reset_engine`, which takes no arguments and is accepted from the settings window only. It deletes
  the data dir except `models/`, the connector Keychain items (`connector.*`), the window data and
  the login item, then restarts the app. API keys and the ChatGPT sign-in stay (Lior: "everything
  except API keys"). Spec `orchestration/docs/specs/reset-engine.md` is `accepted-by-agent` after a
  fresh pre-mortem. Its 3 blockers are fixed, plus two review passes:
  - the page clears localStorage only after the shell has wiped, then calls `finish_reset`;
  - only a folder named `.agentic-engine` (not home or a parent of it, not a symlink) is emptied;
  - the shell waits for the supervisor thread to end and the port to be free, deletes nothing
    otherwise, and restarts the app on any failure after the stop.
- **Why in the shell, not the daemon:** the daemon cannot delete its own open SQLite files or
  restart the app. No new network endpoint either.
- **New kind of destructive action:** `/security-review` run on the PR.
- **Lior should demo:** Reset → the app restarts into onboarding; `ls ~/.agentic-engine` shows only
  `models/`; Notion has to be connected again; Claude still works with the saved key; `ps aux |
  grep -i agentic` shows no leftover voice worker or MCP server. The Rust unit tests do not run in
  CI (cargo check only).

## L1 behavioural e2e in `bun test` (light lane, agent-chosen)

- **Decision:** a new workspace package `packages/e2e` runs the real daemon (own process, throwaway
  HOME and data dir, `LLM_PROVIDER=mock`) and the real overlay build in headless Chromium, with only
  the Tauri shell stood in for (an init script that records every `invoke` and routes events between
  windows). It lives in plain `*.test.ts`, so the required check `CI / Lint · typecheck · test ·
  build` runs it on every PR with no workflow change. 5 scenarios replay today's live bugs (turn end
  to end, New conversation never silent, shortcut recorder with keys on the document, Voice only keeps
  ⌘⇧Space, saved key offered, Reset Engine two-step). Reverting the recorder fix or the busy note
  makes them fail (checked by hand).
- **No fixed ports:** the browser context serves `http://localhost:1420` from the build and proxies
  `127.0.0.1:7777` (HTTP and WebSocket) to the daemon's ephemeral port, sending the daemon's token and
  the dev Origin. So it runs next to a live Engine. The daemon's token/Origin gates are unchanged.
- **New dependency:** `playwright-core` 1.63.0 (Apache-2.0, Microsoft), dev only, no browser
  download: it drives the runner's Google Chrome (`E2E_CHROMIUM_PATH` overrides).
- **Still unproven (needs the Mac shell, L2/L3):** global hotkey registration (hotkeys.rs), the
  wipe in reset.rs, WKWebView-only behaviour, voice.
<<<<<<< HEAD

## L2 macOS e2e job (light lane, agent-chosen; edits `.github/` → Lior merges)

- **Decision:** `.github/workflows/e2e-macos.yml` runs the L1 suite on a free `macos-latest` runner,
  in Playwright WebKit (`E2E_BROWSER=webkit`, closest to WKWebView) and in Chrome, uploads every
  screenshot as the `e2e-screenshots-macos` artifact (14 days) and lists them in the run summary.
  A second job runs `cargo test` for the Tauri shell (hotkeys.rs, reset.rs unit tests never ran in
  CI). Not a required check. Read-only token, pinned SHAs, no secrets, no self-hosted or paid runner.
- **Deferred (spike next):** driving the real Tauri app through a debug-only webdriver behind a
  cargo feature `e2e` with a release guard. The WebKit run covers the webview quirks for now; the
  shell itself (global hotkeys, reset wipe, tray) still needs that spike or Lior's live run.
- **Why not merged by the agent:** CLAUDE.md keeps PRs that edit `.github/` with Lior.
=======
>>>>>>> origin/main
