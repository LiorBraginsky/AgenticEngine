# Built app

The Mac app bundles the daemon as one executable (`Contents/MacOS/agentic-daemon`). The app's shell
starts it, the overlay talks to it, and Quit stops it. This file covers what can be proven without
touching the owner's own Engine.

## Sub-features

- `F12.daemon-starts`: the bundled daemon executable starts on a throwaway HOME and listens on 127.0.0.1 (its pid owns the port).
- `F12.gates`: without the token it answers 401. With the token, `GET /settings` returns the settings it was given.
- `F12.turn`: a typed turn on its main socket is answered by the model (a typed turn through the built daemon).
- `F12.quit`: SIGTERM (what Quit sends) stops it, and its port is free.
- `F12.build-scripts`: the build scripts' own tests (signing, sidecar) pass.
- `F12.finder` (manual): the `.app` opened from Finder starts its daemon, ⌘⇧Space opens the palette, a turn works, and after Quit `lsof -nP -iTCP:7777` is empty.

## How to get to it (user POV)

- `bun run build:app` (the owner runs it: it reads signing identities from the login Keychain). Then open `apps/overlay/src-tauri/target/release/bundle/macos/overlay.app` from Finder.

## Driving it with verify.ts

Preconditions:

- A built app exists at `apps/overlay/src-tauri/target/release/bundle/macos/overlay.app`. Otherwise the flow is `BLOCKED` and prints how to build it.
- `drive F12` is opt-in. `drive all` never runs it.
- Without `--build`, the bundled daemon must be at least as new as the HEAD commit. If its mtime is older, the flow ends `BLOCKED` with `stale build: <binary mtime> < HEAD <commit time>; run drive F12 --build`, and drives nothing: an older binary would prove an older Engine. Uncommitted changes are not compared.

Steps:

- **Bundled daemon (`F12.daemon-starts`, `F12.gates`, `F12.turn`, `F12.quit`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F12`.
  - It starts the app's `agentic-daemon` with HOME, `AGENTIC_DATA_DIR` and `AGENTIC_DAEMON_PORT` set to throwaway values, `EMBEDDING_PROVIDER=none`, the fake voice worker with no prewarm, and the app's `ort-wasm` folder, with the scripted model in `settings.json`.
  - Observe: the port is owned by that pid, no token gives 401, `GET /settings` returns the scripted brain, and `hello from the built app` is answered `Engine heard: hello from the built app`. After SIGTERM it exits and the port is free.
  - Evidence: `F12/binary.json` (the binary's mtime, the HEAD commit and its time, and `stale`), `F12/daemon.log`, `F12/ws-transcript.jsonl`, `F12/settings-view.json`.
- **From this checkout.** Run `bun packages/e2e/src/verify/verify.ts drive F12 --build`. It first runs `bun run --cwd apps/daemon build:sidecar` (seconds to minutes; ad-hoc signed), and refuses if the pinned archives are not already in `target/`, so it never downloads. It then drives `target/sidecar/agentic-daemon-<triple>`.
- **Build scripts (`F12.build-scripts`).** It runs `apps/daemon/scripts/build-app-signing.test.ts` and `build-sidecar-lib.test.ts`. Evidence: `F12/bun-test-build-scripts.txt`.
- **Finder (`F12.finder`).** Manual: the release checklist item. Do it only when no other Engine is running.

## Gotchas

- The app's shell is never started here. It always uses `127.0.0.1:7777` (`sidecar.rs`) and attaches to any daemon already there, which may be the owner's live Engine.
- `bun run build:app` runs `security find-identity` against the login Keychain. The helper never runs it, and `--build` rebuilds only the daemon executable.
- The bundled `.app` may be older than the checkout. Without `--build` that is `BLOCKED` (stale build), never PASS. `--build` rebuilds only the daemon executable, so it is never stale.
- Do not use `scripts/smoke/daemon-smoke.ts` for this. It drops `EMBEDDING_PROVIDER` (so a memory turn would download the embedding model) and inherits the real HOME.
