---
title: Dev Runbook
status: living-document
last-major-update: 2026-12-08
tags: [dev, debugging, commands, cheatsheet]
---

# Dev Runbook

**Purpose:** the "how did I do that again?" cheatsheet. Practical commands for running, verifying, and debugging the engine locally — grouped by the question you're actually asking, not by theory. Add to it whenever you figure something out the hard way.

> Repo layout: `packages/daemon` (Bun WS server), `packages/protocol` (guarded wire contract), `apps/overlay` (Tauri frontend). Runtime: Bun. Daemon listens on `127.0.0.1:7777` (loopback only).

---

## Verify / build (the gate commands)

Run from repo root. These are what "green" means before any change is done (CI runs the same).

| Question | Command |
|---|---|
| Do all tests pass? | `bun test` |
| Does it typecheck? (packages + WS seam) | `bun run typecheck` |
| Does the DOM renderer typecheck? | `cd apps/overlay && bun run typecheck` |
| Is lint clean (zero warnings)? | `bun run lint:strict` |
| Lint without failing on warnings | `bun run lint` |

---

## Run the daemon

```bash
cd packages/daemon && bun run dev
```
- Prints `listening on ws://127.0.0.1:7777` when up.
- Leave the terminal open — it's a long-running process. `Ctrl+C` to stop.
- Live sessions are in memory; memory (threads, facts) persists in SQLite under the data dir (`AGENTIC_DATA_DIR`). Restarting is safe.

**Real model instead of the mock** (macOS): store the key once in the Keychain, then select the
provider:
```bash
cd packages/daemon && bun run keychain-set          # prompts for ANTHROPIC_API_KEY
LLM_PROVIDER=anthropic-api bun run dev
```
Without `LLM_PROVIDER` the daemon uses the mock agent; without a key, memory falls back to the
no-LLM distiller.

**Quick manual round-trip** (separate terminal, daemon running):
```bash
cd packages/daemon && bun run test-client
```
Sends one `session_start`, logs the validated `session_ack` + `session_end`.

---

## Is the daemon actually listening? (port / "is it up?")

```bash
lsof -nP -iTCP:7777 -sTCP:LISTEN
```
- Shows a `bun` row → daemon is up.
- Empty output → nothing listening; the daemon isn't running (or crashed).

**Kill a stuck daemon** (e.g. "port already in use"):
```bash
lsof -nP -iTCP:7777 -sTCP:LISTEN          # find the PID
kill <PID>                                 # graceful
# or, force everything on the port:
lsof -ti:7777 | xargs kill -9
```

---

## Run the Tauri overlay (frontend)

**First make sure the Rust toolchain is on PATH** (needed for any Tauri build). In a fresh shell:
```bash
source "$HOME/.cargo/env"     # only if `cargo`/`rustc` are "command not found"
rustc --version               # sanity check
```

Then:
```bash
# dev mode (Vite HTTP, fast iteration, hot-ish reload)
cd apps/overlay && bun run tauri dev

# production bundle (real packaged .app — slower, full Rust release compile)
cd apps/overlay && bun run tauri build
# built app lands at:
#   apps/overlay/src-tauri/target/release/bundle/macos/overlay.app
open apps/overlay/src-tauri/target/release/bundle/macos/overlay.app
```

- `tauri dev` and `tauri build` are **mutually exclusive in one terminal** — `Ctrl+C` the dev process before building.
- First `cargo` compile pulls dependencies → **several minutes**, normal.
- Always run/test the **freshly built** app from `target/...`, not a copy macOS may have moved to `/Applications` (that one is stale).

---

## Voice in the app (local tier, spec voice-in-app-v1)

Needs `uv` (`brew install uv`) and an Apple-silicon Mac. The daemon starts the Python voice worker
itself on the first mic click; the first run downloads the models (several GB, minutes) and the
state label shows `loading… <model>` meanwhile. Later runs load from the cache.

```bash
# optional: download the default models ahead of time, with progress on stderr
uv run --script packages/voice-worker/voice_worker.py   # then paste the load line from its README

cd packages/daemon && AGENTIC_VOICE=1 bun run dev   # terminal 1 (voice is OFF without AGENTIC_VOICE=1)
cd apps/overlay && bun run tauri dev       # terminal 2
```

Then: open the panel (Cmd+Shift+Space), click the mic (or Alt+V). macOS asks for the microphone
(under `tauri dev` it may name your terminal). Talk; the answer card appears and is spoken.

- Without `AGENTIC_VOICE=1` (or Settings → Voice on) the label says to turn voice on and no worker starts.
- Talk over the answer: it should stop within ~0.5 s (while the Engine speaks, 0.45 s of steady
  speech is needed, so its own voice leaking into the mic does not cut it off). If it still hears
  itself, restart the daemon with `AGENTIC_VOICE_BARGE_IN=0`.
- Before the app: `python3 packages/voice-worker/smoke.py` checks the models alone (load,
  voice speed, recognition) and saves the 8 test phrases as WAVs in `~/agentic-voice-smoke`.
  Compare STT models with `--stt parakeet-tdt-0.6b-v3-uk,parakeet-tdt-0.6b-v3` and try the one-voice
  candidate with `--tts-all zonos3-mini` (details in `packages/voice-worker/README.md`).
- Mixed phrase test: say "Окей, open the settings, і ще одне…" with a short pause in the middle.
  The turn should not be cut at the pause (mixed uk+en phrases wait 0.8 s of silence).
- Tray → "Mute microphone": the macOS mic indicator must go off at once.
- Escape ends voice. The panel stays visible while voice is on (a hidden WKWebView may pause the mic).
- Mute: tray item or `Control+Alt+M` anywhere. The mic state is on `<html data-voice-mic>`.
- Daemon env: `AGENTIC_VOICE_PREWARM=0` skips loading voice models at daemon start;
  `AGENTIC_VOICE_IDLE_MS` (kill the idle worker after that long; default: never, models stay loaded),
  `AGENTIC_VOICE_WORKER_CMD` (JSON array, e.g. the `--fake` worker without models).
- Audio is never written to disk or logged; transcripts are not logged at info level.

---

## Measure the WS Origin (the "spike" debug technique)

Used to find out what `Origin` header a webview actually sends on the WS handshake (dev vs prod differ; the daemon's allowlist depends on it). Useful any time origin-rejection is suspected.

1. Temporarily add **one line** in `packages/daemon/src/index.ts`, immediately **before** the `isOriginAllowed(...)` check, so it logs even rejected origins:
   ```ts
   console.log("[spike] inbound Origin:", req.headers.get("origin")); // TEMP — REVERT
   ```
2. Run the daemon (terminal A) + the app (terminal B). Watch **terminal A** (the daemon prints it, not the app).
3. Read the printed value:
   - `http://localhost:1420` → `tauri dev` (Vite). Confirms `strictPort:1420` held (if it shows `5173`, the port pin failed).
   - `tauri://localhost` → production webview (macOS). **This is the value that ships.**
   - `null` / no line → see "reading the result" below.
4. **Revert the line** when done; confirm `git diff packages/daemon` is empty.

**Reading the result (don't confuse these):**
| Terminal A shows | Meaning |
|---|---|
| `[spike] inbound Origin: tauri://localhost` (or another value) | The app connected — that's the real Origin. |
| **No `[spike]` line at all**, but the app window appeared | The WS never opened — a frontend/connection bug, **not** a `null` origin. |
| `[spike] inbound Origin: null` | The app really sent no Origin — genuinely empty. |

The window must be **visible** during a spike so "window appeared but no log" (connection bug) is distinguishable from "no origin" (a `null` result).

---

## Build the Mac app (one `.app` with the Engine inside)

Prerequisites once: Rust (`rustup`), Bun 1.x, Xcode command line tools.

```bash
git pull && bun install --frozen-lockfile
bun run build:app
open apps/overlay/src-tauri/target/release/bundle/macos/overlay.app
```
- `build:app` compiles the daemon into one binary (`packages/daemon/scripts/build-sidecar.ts`),
  then runs `tauri build --bundles app` with `src-tauri/tauri.bundle.conf.json`, which puts it at
  `overlay.app/Contents/MacOS/agentic-daemon`. Not notarized; built locally, so Gatekeeper does
  not block it.
- **Keep Microphone/Accessibility grants across builds (once per Mac):**
  `scripts/mac-signing-setup.sh`. It makes a self-signed certificate "AgenticEngine Local
  Signing" in the login keychain (asks your login password once to trust it for code signing).
  `build:app` then signs every build with it, so macOS sees the same app and keeps the grants.
  The first build after setup asks "codesign wants to use key": **Always Allow**. You grant the
  Microphone once more after that first signed build (the old grant belonged to the ad-hoc
  signature). `--check` reports the state, `--remove` deletes it (builds go back to ad hoc),
  `AGENTIC_SIGNING=adhoc bun run build:app` forces ad hoc for one build.
- The app starts the daemon on launch and stops it on Quit. If a daemon already listens on
  `:7777` (a `bun run dev` in a terminal), the app uses that one and starts none, so quit the dev
  daemon first when you want to test the bundled one.
- Daemon output: `~/.agentic-engine/logs/daemon.log` (earlier runs: `daemon.log.1` is the previous one, up to `.5`). Every entry starts with its UTC time.
  `tail -f ~/.agentic-engine/logs/daemon.log` while testing.
- The bundled daemon reads API keys from the Keychain only (no `.env`): `bun run --cwd
  packages/daemon keychain-set` once. The first read may show a Keychain prompt: "Always Allow".
- Settings (model, provider) come from the Settings window (`~/.agentic-engine/settings.json`);
  a Finder-launched app does not see your shell's env vars.

**Automated smoke first:** `scripts/morning-smoke.sh` checks the prerequisites, runs the gate
commands, builds the `.app`, then drives the bundled `agentic-daemon` as a separate process on a
temp data dir and a random port (`scripts/smoke/daemon-smoke.ts`: settings, a chat turn, memory
remember → recall, connectors, the approval card, SIGTERM). A fake OpenAI-compatible model
answers every role (brain, fast, memory), so no paid API is called; GET /settings still asks the
Keychain which keys exist. With Ollama running it also does one real turn. `--quick` skips lint
and tests, `--no-app` smokes the daemon from source. It never touches `~/.agentic-engine`.

**Morning check (what "works" means):**
1. No daemon running: `lsof -nP -iTCP:7777 -sTCP:LISTEN` prints nothing.
2. Open the app. Within a few seconds the tray shows ● and `lsof` shows `agentic-daemon`.
3. `⌘⇧Space`, ask something, get an answer.
4. Tray → Quit. `lsof` is empty again.
5. Crash case: open the app, `pkill -9 overlay`; within ~2 s `agentic-daemon` is gone too.
6. Daemon crash: with the app open, `pkill -9 agentic-daemon`; within ~3 s a new one listens
   (tray ○ then ●). Each restart keeps the crashed run's log as `daemon.log.1` (older ones move up to `.5`). It gives up
   after 5 failures in 2 minutes (the last one is in `daemon.log`). A daemon that exits cleanly
   (exit 0, e.g. `kill` without `-9`) is left stopped.
7. Tray → Open at Login (off by default): checking it writes
   `~/Library/LaunchAgents/com.agentic.overlay.login.plist`, unchecking deletes it. Log out and
   back in to see it start. macOS may show a "Background item added" notice. Not offered when
   the app runs from a disk image or a translocated copy (move it to /Applications first); if
   the app moves, the next launch updates the agent's path.

Quit can take a few seconds (up to 10) when the last conversation is still being distilled
into memory: the app waits for it. After a crash, the old daemon needs ~2 s to notice and stops
itself; reopen the app after that, or it may attach to the daemon that is shutting down.

**Voice in the built app.** Voice is off by default. Turn it on in Settings → Voice → "Voice
conversation: On", then quit and reopen Engine (the daemon reads it at start). The bundled
daemon finds the bundled `voice_worker.py` and `uv` in Homebrew or `~/.local/bin`. An
`AGENTIC_VOICE` in the environment still wins (`AGENTIC_VOICE=0` forces it off in a dev run).

**If something fails:** the tray stays ○ → read `daemon.log`; "address in use" → an old daemon
holds 7777 (`lsof` shows its pid, `kill` it); the panel shows an auth error → the token file
`~/.agentic-engine/auth-token` is missing, so the daemon did not start (see the log).

---

## Tauri gotchas hit so far

- **`failed to open icon .../icons/icon.png`** at build — Tauri's `generate_context!` macro needs `src-tauri/icons/icon.png` even if `tauri.conf.json` `"icon"` is `[]`. Fix: generate a full icon set from any 1024×1024 PNG — `bunx @tauri-apps/cli icon <source>.png` — then list the outputs in `tauri.conf.json` `bundle.icon`. (Hit 2026-05-30, walking-skeleton 02b-i spike.)
- **`cargo: command not found`** in an already-open shell after installing Rust — the installer edits your profile but the current shell hasn't reloaded PATH. Fix: `source "$HOME/.cargo/env"` (or open a new terminal).
- **Vite dev origin is `:5173` not `:1420`** unless `vite.config.ts` pins `server: { port: 1420, strictPort: true }`. The daemon allowlist expects `1420`, so an unpinned port gets rejected.

---

## Related

- [[known-gotchas]] — engineering watch-list
- [[architecture]] — Engine + hosts shape
- [[adr/0013-daemon-memory-write-http-surface-caller-auth]] — token + Origin allowlist
