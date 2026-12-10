---
title: "Bundled daemon: one .app that starts and stops the Engine"
status: accepted-by-agent (2026-12-09, Lior asleep; review later)
date: 2026-12-09
roadmap: "Phase 7 (first item: Engine bundled in the .app)"
---

# Bundled daemon: one .app that starts and stops the Engine

## Brief

- **Problem.** `tauri build` produces an `.app` without the Engine. Lior has to run
  `bun run dev` in a terminal, then the app. That is not "install and use", and it blocks the
  morning build-and-test session.
- **Goal.** `bun run build:app` (repo root) builds an unsigned `.app` that contains the daemon,
  starts it on launch, and stops it on quit.
- **Non-goals.** Signing, notarization, auto-update, Windows/Linux packaging. (Restarting a
  crashed daemon and launch at login were added after the first PR; see Design 7 and 8.) No change to the wire protocol, the token/Origin/loopback
  checks, Tauri capabilities or the Keychain.
- **Demo.** On a Mac: `bun install && bun run build:app`, open the `.app` with no daemon
  running, the tray shows ● (connected), a turn works, Quit, and `lsof -iTCP:7777` is empty.
- **Lane.** Heavy (agent-chosen): the daemon's process lifecycle and the token read are runtime
  state the daemon and the overlay share.

## Design

1. **Compile.** `packages/daemon/scripts/build-sidecar.ts` runs `bun build --compile` on
   `src/index.ts` for the Rust host triple, with `.env`/`bunfig.toml` autoload off (and an ad-hoc
   `codesign` on macOS), into
   `apps/overlay/src-tauri/target/sidecar/agentic-daemon-<triple>` (a build output under `target/`, which git and ESLint already ignore), and copies
   `ort-wasm-simd-threaded.{mjs,wasm}` from onnxruntime-web next to it.
2. **Bundle.** `apps/overlay/src-tauri/tauri.bundle.conf.json` is merged only by `build:app`
   (`tauri build --config …`): `externalBin` puts the daemon at `Contents/MacOS/agentic-daemon`,
   `resources` puts the ort files at `Contents/Resources/ort-wasm/`. The base `tauri.conf.json`
   does not name them, so `tauri dev` and CI's `cargo check` need no sidecar file.
3. **Start** (`src-tauri/src/sidecar.rs`, in `setup`). Nothing is started when something already
   listens on `127.0.0.1:7777` (a dev daemon) or when no `agentic-daemon` sits next to the app's
   executable (dev build). Otherwise `std::process::Command` (no shell plugin, no capability:
   the webview still cannot start processes), working dir `<dataDir>`, with `AGENTIC_PARENT_PID`,
   `AGENTIC_ORT_WASM_DIR` (bundled dir only), PATH plus the Homebrew dirs, and `AGENTIC_ENV`,
   `MEMORY_DEBUG`, `AGENTIC_DAEMON_PORT` removed (the app reads keys from the Keychain only).
   Output goes to `<dataDir>/logs/daemon.log` (dir 0700, files 0600), the previous run's kept as
   `.log.1`. The daemon no longer prints the reply text at info level, only its length.
4. **Token.** On the first run the overlay can ask for the token before the new daemon has
   minted it. `read_auth_token` became async and, only while the daemon we started is alive, waits
   up to 15 s for a non-empty `<dataDir>/auth-token` off the main thread.
5. **Stop.** On `RunEvent::Exit` the shell sends SIGTERM, waits 10 s, then kills. The daemon
   handles SIGTERM/SIGINT by `server.stop(true)` (sockets, connector children, embedding drain,
   and the dismiss/distill each closed socket starts, ADR-0012) with an 8 s cap
   (`packages/daemon/src/lifecycle.ts`), so a quit does not cut off the last thread's distill. If the app dies without a clean quit, the
   daemon sees its parent pid change and shuts itself down within ~2 s, so the next launch can
   bind 7777.
6. **Embeddings.** A compiled binary has no `node_modules`, so `import.meta.resolve` throws.
   `resolveOrtWasmDir` takes `AGENTIC_ORT_WASM_DIR` first, and returns null instead of throwing,
   so a missing runtime degrades memory to lexical-only rather than killing the daemon.

7. **Restart.** A supervisor thread checks the child every 2 s. When it exited and the app is not
   quitting, it starts a new one after 1, 2, 4, 8, 16 s; after 5 crashes within 2 minutes it
   gives up (logged). `stop` sets a flag first, and a child spawned after that flag is killed at
   once, so quitting never leaves a restarted daemon behind.
8. **Open at Login.** Tray checkbox, off by default, offered only for a bundled `.app`. On: a
   per-user LaunchAgent `~/Library/LaunchAgents/com.agentic.overlay.login.plist` (0644,
   `/usr/bin/open <the .app>`, `RunAtLoad`). Off: the file is deleted. No crate, no capability.
   Not offered from `/Volumes/` or an App Translocation path; each launch re-points an enabled
   agent at the current bundle.

## Shared runtime state (gate 2)

- Port `127.0.0.1:7777`: the shell probes it to decide whether to start a daemon; the tray poll
  reads it for ●/○. Neither changes what the daemon replies.
- `<dataDir>/auth-token`: minted by the daemon, read by the shell. Unchanged format.
- Process tree: the app is the daemon's parent; `AGENTIC_PARENT_PID` ties their lifetimes.

## Proof

- Process: `lifecycle.process.test.ts` runs the real `src/index.ts` (port 0, temp data dir): SIGTERM
  → exit 0; a parent pid that is not its parent → it shuts itself down.
- Unit: `lifecycle.test.ts`, `build-sidecar-lib.test.ts`, `resolveOrtWasmDir` tests, Rust
  `sidecar::tests` (token wait, log rotation, PATH, data dir).
- Runtime on Linux (the CI shell target): the built app started the bundled daemon, which
  listened and minted the token; `kill -9` of the app made the daemon exit by itself in ~2 s;
  with a daemon already listening the app started none; SIGTERM stopped the daemon with exit 0.
  A compiled binary loaded the ort wasm from an outside directory and ran a model.
- **Unproven on macOS** (needs Lior's Mac): the `.app` layout, Keychain prompts for the new
  binary, the clean-quit path, and the first-run token wait in WKWebView.
