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

## Onboarding "main way" (ONB-04 rethink), PR 205

Lior's live test (21:04 Kyiv): "Voice only" and "Both" looked the same (they were: the palette
hotkey is always bound since PR 199). He wanted the hotkeys editable right in that step and the
pick to be the *main* way that forbids nothing. Council (3 lenses: simplicity, voice-first habit,
engineer/minimalist) agreed: drop "Both". Lior picked option A and added: **the main hotkey
follows the main way** (main = Talk → ⌘⇧Space opens voice, the window gets the other shortcut).

- **Lane: light** (agent-chosen). Daemon schema unchanged (`usage` still parses
  keyboard | voice | both, comment updated); the overlay writes only keyboard | voice.
- **Main way = stored `usage`, never inferred from the keys** (`mainWayOf`: "voice" is Talk;
  "keyboard", "both" and missing are Type). Inferring from keys was tried and kept producing edge
  cases in review. Known limit, accepted: an install that picked the old "Voice only" kept the
  Type keys (⌘⇧Space window), so it reads as Talk with keys that don't follow until the main way
  is picked again. Only Lior's test installs can be in that state; re-picking fixes it.
- **Changing the main way swaps the two shortcuts** (`swapHotkeys`), in onboarding and Settings.
  The window can't take a key without ⌘/⌃/⌥ (PageUp, F5, Shift+F5) or the voice key
  (`fixPalette` → ⌥⇧Space, or ⌘⇧Space). A round trip restores PageUp when voice had it; a custom
  bare voice key (F5) comes back as PageUp. ⌃⌥M (mute) is refused when recorded. Shortcuts recorded on an onboarding card stay on it.
- **Onboarding sends only the pick and the recorded keys**; main applies the same computation to
  the Engine's current settings (`withChoice`), so a late or missing copy in the widget can't
  write stale keys. A refused or failed save is logged (console.warn, no values).
- **Talk in onboarding turns voice on**; in Settings it does not (voice keeps its own switch), and
  Settings warns when Talk is main but voice is off (the main shortcut then does nothing).
- **hotkeys.rs no longer reads `usage`**: palette always, voice whenever voice is on. Behaviour
  change for an existing "Keyboard" pick with voice on: the voice hotkey (PageUp) is now bound.
  Intended ("not forbidding the other"); only Lior's own install can be in that state.

**Proven:** unit tests (onboarding, usage, Settings shortcuts) and the L1 e2e "onboarding: main
way" (real daemon + real widget/main pages: Talk + a shortcut recorded on the card land in
settings.json, voice on, `apply_hotkeys` called).
**Unproven (Lior, on the Mac):** the shell re-binding ⌘⇧Space to voice after the swap (Rust tests
updated; CI only `cargo check`s them); recording a key that is currently bound globally. Try:
fresh onboarding → pick Talk → ⌘⇧Space starts the pill, ⌥⇧Space opens the window.

## GPU orb and voice-only without the mic (PR 211)

Context: Lior asked (22:17 Kyiv) for really good animated avatars (orb + a few cute characters),
state colours, and said the voice-only mic icon looks dumb. Research and live prototypes:
https://claude.ai/artifact/NXwiKQ91ib3ALaNT1ahX9b (Lior picks the character style in the morning).

- **Lane: light (agent-chosen).** Overlay-only presence rendering: no daemon reply, protocol,
  settings schema, auth or capability change. The presence state machine is untouched; the GPU
  orb only reads the state and level the CSS orb already got.
- **The orb is drawn by a WebGL shader** (`presence/gl-orb.ts`, colours per state in
  `presence/orb-look.ts`) over the CSS orb, which stays as the fallback (no WebGL, or the user
  asks for reduced motion). Why: Lior wants rich animation and colour changes per state
  (idle, listening, thinking, working, speaking, attention); the CSS gradient can't do that.
  No dependency, no asset. One GL context per orb; a canvas dropped by its view frees its
  context after 2 s; views that re-render (onboarding steps) destroy their old presences at once. It draws only inside an animation frame, so
  a hidden window (which WebKit gives no frames, even when `document.hidden` stays false)
  draws nothing. After 8 failed GPU tries in a row (no WebGL, a rejected shader, a context
  lost before its first frame) the presence stays on the CSS orb; showing the palette, the pill
  or the widget strip gives it one more try, and a new look starts over.
- **Voice only: the mic glyph is gone.** The pill shows no avatar and no stand-in: the sound wave
  leads while listening, hearing and speaking; three dots while thinking; other states show only
  the status line. Onboarding's "Voice only" preview shows a
  sound-wave icon instead of a mic. The option itself stays (removing it changes the daemon
  settings catalog, and Lior said "remove the icon or the option": the cheaper reversible one).
- **Unproven on macOS (gate 1).** From a cold start of the built app:
  1. Look = Orb. ⌘⇧Space palette and the voice pill show a glassy swirling orb, not a flat dot.
  2. Talk: it turns teal and swells with your voice; thinking: warm orange/magenta swirl;
     long work: violet with a small spark circling; speaking: coral, pulsing with the voice.
  3. Colours flow between states (about a third of a second), no jumps.
  4. Leave it idle a minute: Activity Monitor shows only light CPU/GPU load from Engine
     (not measured; a visible orb draws ~30 fps when calm, every frame only with a voice
     level; hidden, it only checks twice a second; the CSS orb shows until the first GPU frame).
     Hide the pill and palette: Engine's GPU use should drop to about zero (each hidden orb
     still wakes a timer twice a second, without drawing).
  5. Close and reopen the lid (sleep): after you summon Engine again the swirling orb comes back
     (after a lost GPU context it retries on a later update while on screen, 1 s later; failed
     retries wait 2, 4 … up to 60 s, at most 8 in a row; a drawn frame starts over).
  6. Look = Voice only: the pill has no mic icon; the wave leads.
  7. System Settings → Accessibility → Reduce motion: the orb falls back to the calm CSS orb.

## Who answers each turn, voice defaults (PR 214, 2026-12-10 ~23:00 UTC)


Lior was going to sleep and said to decide alone. Lane: **heavy**, chosen by the agent. The PR adds daemon replies that the overlay reads (shared behaviour) and changes what the `voice.tts` migration produces. So: the spec settings-voice-one-default.md was amended (accepted-by-agent), there is a producer → consumer test (packages/e2e/src/who-answers.test.ts: the real daemon read through the overlay's own client), /security-review, and a separate review. No frozen surface and no auth model change.

| Decision | Why | What Lior should check or demo |
|---|---|---|
| New **turn trace**: `[turn]` lines in daemon.log, plus `<dataDir>/logs/turns.log` (JSONL, owner-only) | The 2026-12-10 live test: the mock answered for hours and no log said so. Stores a **new kind of user data**: model ids, languages, timings, error codes. Never what was said. | `tail -f ~/.agentic-engine/logs/turns.log` while talking. Every turn should show heard / answered / spoken. |
| New endpoint `GET /settings/turns` | The Model tab polls it every 3 s. `GET /settings` reads the Keychain once per key, so it is too heavy to poll. Same handler as the other settings routes: Host, Origin allowlist and token. | Settings → Model → "Who answers you". |
| New endpoint `POST /settings/voice-models/remove` | ~9 GB of voice models nobody used, and no way to remove them in the app. It deletes only `<HF cache>/models--<catalogue repo>`, and the path comes from the catalogue, never from the request. It refuses a model in use, the helpers, the built-in voice, and anything downloading. Two clicks in the UI. | Remove the models not in use (checklist in the PR). |
| Default brain: `claude-sonnet-4-6` → `claude-sonnet-5-5` | Newer, and cheaper in cost.ts ($2/$10 vs $3/$15 per MTok). It applies only where `models.brain` is not set (the Claude quick-setup choice). | Ask Engine something: the Model tab should say claude-sonnet-5-5 (Anthropic). |
| Default voices: each language gets its own voice again (uk Holos, en Kokoro, ru Qwen3-TTS), and the macOS voice fills gaps; ZONOS3-Mini is no longer the default | Lior heard ZONOS3-Mini (English preset) and found it awful. No open model speaks uk/en/ru equally well, so we go back to one voice per language. This reverses the 2026-12-10 "one voice for every language" default, which was only possible with ZONOS. **Existing settings files are not migrated**: Lior sets his voices in Voice → Voice per language. | Pick Holos / Kokoro / Qwen3 per language and judge them. If one voice for all languages is still the goal, we need to find and test a better multilingual model. |
| Parakeet (UK) catalogue patterns now match the repo's real files | The catalogue asked for `special_tokens_map.json` and `vocab*`, which that repo does not have, so the download always "failed" even though the model was on disk. | The Parakeet row says "✓ On this Mac". |

Pre-mortem (fresh reviewer, 2026-12-10 ~23:30 UTC): 0 blockers. Notes kept for Lior: Remove deletes from the shared Hugging Face cache (the panel says so), so another app using the same repo would need to download it again. The Who card names the model new turns use; a conversation still open keeps the model it started on until it ends. The `claude-sonnet-5-5` id is verified only by its first live call.

Unproven until Lior's run: everything visible in the UI, and the voice fallback trace on a real worker.
