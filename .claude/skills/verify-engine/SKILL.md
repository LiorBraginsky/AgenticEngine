---
name: verify-engine
description: "Drive Engine (the desktop assistant in this repo) the way a user does and keep the proof: the daemon over HTTP and WebSocket (main, voice, bridge sockets), the overlay pages (palette, widget, Settings, onboarding) in Chromium with the Tauri shell stood in for, and the daemon bundled in the built Mac app. Use it to prove a behaviour change or a no-behaviour-change refactor, to check one critical flow (F1-F17) before a PR, or when a test passes but you need to see the real app do it."
---

# Verify Engine

Engine is a local Bun daemon (`apps/daemon`) and a Tauri overlay (`apps/overlay`). A user types
or talks into the overlay. The overlay talks to the daemon on `127.0.0.1:7777` with a bearer token
and the Origin `tauri://localhost`. This skill never uses port 7777. The owner's own Engine may be
running there, and this skill must not touch it. Every instance here has its own throwaway HOME, its
own data dir, an ephemeral port and the fake Keychain. The brain is the scripted model, a loopback
OpenAI-compatible server that answers from a script and is never a paid model. Voice uses the
Python worker in `--fake` mode (`python3 packages/voice-worker/voice_worker.py --fake`, stdlib
only) with `AGENTIC_VOICE_PREWARM=0`, in every instance: the launched one, every flow's
(`withDaemon`, `withOverlay`, F12). A flow cannot replace the worker command. The real worker
(`uv run --script voice_worker.py`) downloads about 560 MB of packages and models, so the skill
checks for it (Doctor, and in every flow) and fails if it ever runs under a daemon it started.
Choosing a voice (onboarding's languages, Settings) makes the daemon fetch voice models with
`uv run ... snapshot_download`, so every daemon also gets a PATH without any folder that holds
`uv`, plus `UV_OFFLINE=1` and `HF_HUB_OFFLINE=1`: the download fails with "uv is not installed"
and fetches nothing. External agents see `AGENTIC_CLAUDE_BIN=/usr/bin/false` as their CLI, never
the owner's own. All of this is `instanceEnv` in `packages/e2e/src/verify/instances.ts`.

The only entry point is the helper `packages/e2e/src/verify/verify.ts`. Run every command from the repository root.

## Launch

```sh
bun packages/e2e/src/verify/verify.ts launch      # run it in the background; it stays up
```

Readiness:
- It is ready when it prints `READY daemon pid <pid> on 127.0.0.1:<port>, scripted model <url>, HOME <tmp>`. That HOME is `$TMPDIR/safety-net-<random>/home` (made by `packages/e2e/src/safety-net/harness.ts`). The launch process's own HOME is `$TMPDIR/verify-engine-<run-id>/home`.
- At that point the daemon answered an authorized request, and its data dir already holds `settings.json` with the brain set to `openai-compat:scripted-brain@scripted`.

What it writes:
- It creates the run folder `packages/e2e/artifacts/verify/<run-id>/` (git-ignored).
- It writes `state.json` there: pids, port, HOME, data dir and git HEAD.
- It records every pid it starts in `pids.jsonl`, and every throwaway folder in `scratch.jsonl`.
- `packages/e2e/artifacts/verify/current` names the current run.

Isolation:
- The launch process imports `test-setup/child-isolation.ts` before anything else. That import installs the Keychain guard (`security` cannot run) and the fake Keychain.
- Each daemon it starts preloads the same guard through `BUN_OPTIONS`.

Teardown is `cleanup` (below). Do not Ctrl-C the launch process and walk away: cleanup is what checks that nothing was left behind.

## Doctor

```sh
bun packages/e2e/src/verify/verify.ts doctor
```

Doctor is read-only. Every line is `PASS` or `FAIL`. Run it first, and again whenever anything looks off.

What it checks:
- **Tools:** bun is 1.4.x, `python3` is on PATH (the fake voice worker needs it), and a Chromium starts headless and closes again (`E2E_CHROMIUM_PATH`, else the installed Chrome).
- **Processes:** the launch supervisor and the daemon are alive and are ours (their command lines match).
- **Port:** it is not 7777, and our daemon pid owns it (`lsof`).
- **The daemon's environment:** HOME and `AGENTIC_DATA_DIR` are the throwaway ones, `BUN_OPTIONS` preloads `test-setup/child-isolation.ts`, and `AGENTIC_VOICE_WORKER_CMD` is the fake worker with `AGENTIC_VOICE_PREWARM=0`.
- **No real voice worker:** walking the process tree (`ps -axww -o pid=,ppid=,command=`) from every live pid in `pids.jsonl`, no descendant runs `voice_worker.py` without `--fake`, and none runs `uv run`.
- **Checkout:** git HEAD is the one launch saw.
- **Daemon:** with no token it answers 401. With the token, `GET /settings` answers 200 with the scripted brain.

If doctor fails, do not drive. Run `cleanup` and launch again.

## Drive

Each flow gets a fresh instance of its own. It never uses the launched one, so flows cannot leak
state into each other. The launched instance is for `doctor`, `turn` and `api`.

```sh
bun packages/e2e/src/verify/verify.ts drive all            # F1-F11, F13-F16; F17 prints its manual recipe
bun packages/e2e/src/verify/verify.ts drive F3 F7          # some flows
bun packages/e2e/src/verify/verify.ts drive F12            # opt-in: the daemon inside the built .app
bun packages/e2e/src/verify/verify.ts drive F12 --build    # rebuild that daemon from this checkout first (can take minutes)
bun packages/e2e/src/verify/verify.ts turn "hello"         # one typed turn on the launched instance
bun packages/e2e/src/verify/verify.ts api GET /settings    # one authorized call; add a JSON body for PUT/POST
```

Each flow prints one line per check: `PASS` or `FAIL`, then what was observed. It ends with
`F<n>: PASS|FAIL|BLOCKED (<s>) evidence <dir>`. The exit code is 0 only when every flow passed.

Every flow also checks its own instance:
- right after start: the daemon's `AGENTIC_VOICE_WORKER_CMD` (read from the live process) is the fake worker, else the flow stops there;
- before the daemon is stopped: no descendant of it is the real voice worker or `uv run` (each descendant is also written to `pids.jsonl`);
- after it is stopped: nothing it started is still running.

F12 without `--build` ends `BLOCKED` with `stale build: <binary mtime> < HEAD <commit time>; run drive F12 --build`
when the daemon inside the built `.app` is older than the HEAD commit. It never reports a stale
binary as PASS. See `features/built-app.md`.

What each flow does, with the handles it uses, is in the feature map,
`.claude/skills/verify-engine/features/` (start at its `README.md`). Below, `features/` always
means that folder. Overlay flows drive the real overlay build in Chromium. Their stable
handles are:
- the palette input, by placeholder `Ask Engine anything…`;
- the mic, `#voice-toggle` with `data-voice`;
- the voice surface, `#companion`;
- Settings tabs, by name in `#settings-sidebar`, and fields by `button[name=…]` (a list) / `input[name=…]`;
- the widget card, `.proactive-card`.

Shell events (`panel-shown`, `voice-hotkey`) are delivered the way the Tauri shell sends them,
through `__e2eDeliver`. Every command a page sends to the shell is recorded.

To drive something the flows do not cover yet, write it in the same style:
- daemon flows: `packages/e2e/src/verify/flows-daemon.ts`, which uses `withDaemon`;
- overlay flows: `flows-overlay.ts`, which uses `withOverlay`.

Register the new flow in `FLOWS` in `verify.ts`, then add its recipe to the matching feature file.

## Evidence

Everything goes to `packages/e2e/artifacts/verify/<run-id>/`. It is git-ignored, and cleanup keeps it.

Per flow, in `<run-id>/<F-id>/`. Every flow writes:
- `steps.log`: every step and check, with timestamps;
- `result.json`: the verdict, the checks and the error;
- `model-requests.json`: what the daemon actually sent the model;
- `data-settings.json`, `data-logs-*`: the data dir files read back after the flow (for daemon-only flows, `data-logs-*` is the daemon's own log output on disk).

Overlay flows (F1, F2, F4, F7, F8, F11, F13, F15, F16) and F12 also write:
- `daemon.log`: the daemon's stdout and stderr;
- `ws-transcript.jsonl`: every frame on the sockets the pages opened, each way, audio left out;
- `*.png` plus `*.aria.txt` (overlay flows): a screenshot and an ARIA snapshot of the page at that step;
- `shell-calls.json` (overlay flows): the commands the overlay sent the shell.

Daemon-only flows (F3, F5, F6, F9, F10, F14) have no `daemon.log`: their harness
(`packages/e2e/src/safety-net/harness.ts`) keeps the daemon's stdout to itself. They write a
transcript per socket conversation instead, named for the step: for example `F3/ws-remember.jsonl`,
`F3/ws-recall.jsonl`, `F3/ws-recall-after-edit.jsonl`, `F3/ws-recall-after-forget.jsonl`,
`F5/voice-transcript.jsonl`, `F6/ws-read.jsonl`, `F14/ws-before-restart.jsonl`.

Request and response bodies are `*.json` named for what they hold: `F3/http-memory-edit.json` and
`F3/http-memory-forget.json` (method, path, request, status, response), `F9/http-routes.json`
(the status of every route), `F6/connector-add.json`, `F4/bad-put.json`. Flows that run the feature's
own tests keep their output in `bun-test-output.txt`. The exact files of each flow are named in its
feature file under `features/`.

Per run:
- `summary.json`;
- `manual/` for `turn` and `api` output;
- `state.json`, `pids.jsonl` (every process started, and every descendant seen), `scratch.jsonl` (every throwaway folder made).

Proof standards:
- Drive the user's path: the overlay page, or the HTTP/WS request the overlay sends. Never call internal setters.
- A PASS needs the action and a second view of the result; how PASS, BLOCKED and MANUAL are reported is in `features/README.md`.
- Do not trust a name such as "dry run". Observe it.
- The only mocks are at production boundaries: the model server, the voice worker, the Keychain and the Tauri shell.

## Cleanup

```sh
bun packages/e2e/src/verify/verify.ts cleanup
```

Steps:
1. While the recorded pids are alive, it walks the process tree from them (`ps -axww -o pid=,ppid=,command=`) and writes every descendant into `pids.jsonl`, so a child that outlives its parent is still known. A real voice worker or `uv run` found there is a FAIL line (it is still stopped).
2. It asks the launch supervisor to stop (a `stop` file) and waits for it.
3. It stops what still runs, children first: the tree under each live recorded pid (deepest first), then every pid in `pids.jsonl`, newest first. Each only while its command still has the recorded marker. SIGTERM, then SIGKILL after a grace period.
4. It checks that every recorded pid is gone and that the base port is free.
5. Only then, so no live child can write it again, it removes the scratch folders in `scratch.jsonl` plus `$TMPDIR/verify-engine-<run-id>`: only folders in `$TMPDIR` whose name starts with `verify-engine-`, `safety-net-` or `e2e-home-`. It checks that each is gone.
6. It prints `PASS`/`FAIL` for the processes and the scratch, then `evidence kept: <dir>`. The exit code is 0 only when all is clean.

It never kills by name. It never touches port 7777 or a process not descended from a pid this run started. Run it after every failed attempt too.

## Helpers

All helpers are in `packages/e2e/src/verify/`:

| File | What it holds |
|---|---|
| `verify.ts` | the CLI above |
| `instance.ts` | `launch`, `doctor`, `turn`, `api`, `cleanup` |
| `flows-daemon.ts` | F3, F5, F6, F9, F10, F14 |
| `flows-overlay.ts` | F1, F2, F4, F7, F8, F11, F13, F15, F16 |
| `flow-app.ts` | F12 |
| `instances.ts` | `withDaemon` (`packages/e2e/src/safety-net/harness.ts`) and `withOverlay` (`packages/e2e/src/harness.ts`) |
| `run.ts`, `proc.ts`, `flow.ts` | the run folder, the pid ledger, and checks plus evidence |

The behavioural tests behind the flows are in `packages/e2e/src/flows/`:

```sh
bun test packages/e2e/src/flows/
```

## What the stand-in does not prove (Chromium in place of the Tauri window)

- **Window actions are recorded, not performed.** Show, hide, move and resize, `set_pill_mode`, `reset_engine`, `finish_reset` and `restart_daemon` are recorded only. That the window really hides, and that `reset.rs` really wipes, are unproven here.
- **Global hotkeys (`hotkeys.rs`) are not bound.** The events they send are injected instead. That the voice hotkey is bound while voice is off is proven only in the built app: the Rust unit test shows only that the voice switch does not change the wanted shortcuts.
- **The pages see the dev Origin.** They are served at `http://localhost:1420`, and the daemon runs with `AGENTIC_ENV=dev`. The real app uses `tauri://localhost` with a production daemon. F9 checks the production gate on the daemon directly.
- **Rendering engine.** WKWebView and Chromium differ in rendering and in CSP enforcement: CSP comes from a meta tag, and it is untested in WKWebView.
- **No real microphone or speakers.** There is no microphone permission. The stand-in mic plays PCM, the fake voice worker transcribes it to `fake transcript N samples`, and audio is never heard.
- **No real displays.** Monitors and the cursor position are stubbed (one 1440x900 display).
- **Not present:** the tray menu, Dock and app lifecycle, and the sidecar's supervision (start, restart on crash, stop on Quit).

## Manual only

These items are on the release checklist and cannot be run here. Each one is marked "manual" in its feature file:
- real model downloads (Hugging Face);
- connector OAuth sign-in;
- real voice: microphone permission, real STT/TTS, and F17 reply language per sentence;
- the `.app` launched from Finder, with its hotkeys and Quit;
- the Rust side of Reset;
- the real-Keychain round trip: `AGENTIC_TEST_REAL_KEYCHAIN=1 bun test apps/daemon/domains/secrets/cloud-secrets.daemon.test.ts` adds one item of service `agentic-engine-test` to the login Keychain and deletes it (never `agentic-engine`); it is skipped without that switch.
