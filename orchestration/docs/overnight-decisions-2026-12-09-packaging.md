# Overnight decisions 2026-12-09: packaging (one `.app` with the Engine)

Lior was asleep and asked agents to decide alone. Review these later.

- **Agent-chosen heavy lane, spec `accepted-by-agent`.** `specs/bundled-daemon-sidecar.md`. Why
  heavy: the daemon's process lifecycle and the first-run token read are runtime state the
  daemon and the overlay share. The fresh-thread pre-mortem ran after the code (the coordinator
  asked for a morning-ready build), so it is a check on the code, not a gate before it.
- **The shell spawns the daemon with `std::process`, not `tauri-plugin-shell`.** Why: no new
  crate and no new capability; the webview still cannot start any process. Undo: revert the PR;
  the app goes back to needing `bun run dev`.
- **New stored data: `~/.agentic-engine/logs/daemon.log` (+ `.log.1`).** The daemon's console
  output, owner-only (dir 0700, files 0600), two files at most, rotated per launch. The security
  review found the daemon printed every full reply at info level (`agent final text`); it now
  prints only the length. Check: skim a log after a session for anything else that should not
  be there (error paths can still print provider error objects).
- **The bundled daemon never uses `.env`**: `AGENTIC_ENV` is removed when spawning, the binary is
  compiled with `.env`/`bunfig.toml` autoload off (Bun turns it on by default for compiled
  binaries; found by the pre-mortem), and it runs in the data dir. Keys come from the Keychain
  only, as the release design says.
- **A quit waits for the last distill** (up to 8 s in the daemon, 10 s before the shell kills),
  found by the code review: before, the daemon outlived the overlay, so a closed thread was
  always distilled; now the app's quit ends the daemon too. `stop-waits-for-dismiss.daemon.test.ts`
  proves it on a real daemon and socket. Unproven UX: Lior should check that Quit does not feel
  hung (it can block up to 10 s while a distill finishes).
- **The daemon's PATH gets `/opt/homebrew/bin` and `/usr/local/bin`** so stdio MCP connectors
  (`npx`, `uvx`) work from a Finder launch. Those dirs are already on every Homebrew user's PATH.
- **Restart a crashed daemon** (second PR): back off 1–16 s, give up after 5 crashes in
  2 minutes. Why give up: a daemon that cannot stay up (bad key file, broken binary) should not
  spin the CPU or rotate away its own crash log. A clean exit (0) is not restarted, and a
  restart that could not spawn is retried (it counts toward the 5). The decision logic has unit
  tests; the whole loop was only seen working in the author's manual Linux run (`kill -9` of the
  daemon → a new one in ~3 s), so it is **unproven** until Lior's runbook step 6.
- **Open at Login is a tray checkbox writing a LaunchAgent plist**, not `tauri-plugin-autostart`
  and not the Settings window. Why: no new crate, no new capability for the webview, and the
  Settings window would need a new IPC command into the shell. Off by default, only offered for a
  bundled `.app` at a stable path (not a disk image or an App Translocation copy); a moved app
  re-points the agent at the next launch. Unproven on macOS: Lior should tick it, log out and in. Follow-up: move it into
  Settings once the shell has a settings bridge; consider `SMAppService` (macOS 13+) later.
- **Not done:** signing/notarization; the macOS CI build of the `.app` is a separate PR that
  edits `.github/`, so only Lior can merge it.
- **Unproven on macOS** (proven on Linux only, see the spec): Lior should run the "Morning
  check" in `dev-runbook.md` ("Build the Mac app").
- **Voice worker bundled** (third PR): `voice_worker.py` ships in `Contents/Resources/voice-worker/`;
  the shell passes its path in `AGENTIC_VOICE_WORKER_SCRIPT` (a new env name, kept apart from
  `AGENTIC_VOICE_WORKER_CMD`), and the daemon's PATH gains `~/.local/bin` for uv's own
  installer. Agreed with the voice thread, which owns the on/off switch (settings field after
  PR 167). Unproven on macOS until that switch exists; meanwhile the runbook's dev-daemon route.
- **macOS CI build of the `.app`** (`.github/workflows/app-build.yml`, fourth PR, Lior merges it
  because it edits `.github/`): builds the unsigned `.app` on `macos-latest`, checks that the
  daemon, ort runtime and voice worker are inside, smoke-tests the bundled daemon (listens, mints
  the token, exits on SIGTERM) and the Engine examples server, and uploads a zip (7 days). Not a
  required check, since macOS runners can queue for a long time; runs on demand, on pushes to
  `main` touching the app/daemon, and on PRs touching packaging. Read-only token, no secrets, no
  signing; actions pinned to the same SHAs as `ci.yml` plus `upload-artifact` v7.0.2. Also
  scrubbed: an inherited `AGENTIC_VOICE_WORKER_CMD` no longer reaches the bundled daemon (PR 176).
