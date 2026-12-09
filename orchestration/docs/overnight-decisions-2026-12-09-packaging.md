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
- **Not done:** restart a crashed daemon (the tray shows ○; restart the app), launch at login,
  signing/notarization, a macOS CI build of the `.app`.
- **Unproven on macOS** (proven on Linux only, see the spec): Lior should run the "Morning
  check" in `dev-runbook.md` ("Build the Mac app").
