# Running Engine on a Mac

Layout: `packages/daemon` (the Engine, a Bun server on `127.0.0.1:7777`), `packages/protocol`
(wire contract), `apps/overlay` (Tauri app), `packages/voice-worker` (Python voice models).

## Install

Once per Mac: Bun 1.4.x (CI uses 1.4.4), Rust (`rustup`), Xcode command line tools, and `uv`
(`brew install uv`) for voice. Then, from the repo root:

```bash
bun install --frozen-lockfile
```

If `cargo` is "command not found" in an open shell after installing Rust: `source "$HOME/.cargo/env"`.

## Test

```bash
bun run lint:strict && bun run typecheck && bun run --cwd apps/overlay typecheck && bun test && bun run --cwd apps/overlay build
```

`scripts/morning-smoke.sh` builds the `.app` and drives the bundled daemon on a temp data dir with
a fake model (`--quick` skips lint and tests, `--no-app` smokes the daemon from source). It never
touches `~/.agentic-engine`.

`bun run test:live` (macOS only) runs the live suite: real voice models, the real brain (your
Keychain key) and the real overlay in Chromium, with phrases a macOS voice speaks in place of the
microphone. It uses a temp data dir and its own port, only reads `~/.agentic-engine`, makes a few
real model calls (a few cents at most) and exits 0 when all pass.

## Run in development

```bash
cd packages/daemon && bun run dev        # terminal 1: prints "listening on ws://127.0.0.1:7777"
cd apps/overlay && bun run tauri dev     # terminal 2
```

- The daemon follows `~/.agentic-engine/settings.json` (the Settings window); its default is the
  real model. `LLM_PROVIDER=mock bun run dev` answers with the offline mock instead.
- API keys live in the Keychain: `bun run --cwd packages/daemon keychain-set [anthropic|openai|google|compat:<name>]`.
- Voice: turn it on in Settings → Voice (or `AGENTIC_VOICE=1 bun run dev`). The first use downloads
  the models (several GB).
- Hotkeys: ⌘⇧Space opens Engine, PageUp talks (both editable in Settings).
- Is the daemon up? `lsof -nP -iTCP:7777 -sTCP:LISTEN`. A stuck one: `kill <pid>` from that list.
- `bun run --cwd packages/daemon test-client` sends one turn to a running daemon.

## Build the Mac app

```bash
bun run build:app
open apps/overlay/src-tauri/target/release/bundle/macos/overlay.app
```

- The `.app` contains the daemon, starts it on launch and stops it on Quit. If a daemon already
  listens on `:7777`, the app uses that one, so quit a dev daemon first.
- The bundled daemon reads keys from the Keychain only (no `.env`) and settings from the Settings
  window; a Finder-launched app does not see shell env vars.
- To keep the Microphone grant across builds, run `scripts/mac-signing-setup.sh` once; `build:app`
  then signs with that local certificate (answer "Always Allow" for codesign on the first build).
- Logs: `~/.agentic-engine/logs/daemon.log` (earlier runs `daemon.log.1` … `.5`).
- Run the freshly built app from `target/…`, not an older copy in `/Applications`.
