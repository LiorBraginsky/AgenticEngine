# Overnight decisions 2026-12-09: packaging (one `.app` with the Engine)

Lior was asleep and asked agents to decide alone. Review these later.

- **Agent-chosen heavy lane, spec `accepted-by-agent`.** `specs/bundled-daemon-sidecar.md`. Why
  heavy: the daemon's process lifecycle and the first-run token read are runtime state the
  daemon and the overlay share. The fresh-thread pre-mortem ran after the code (the coordinator
  asked for a morning-ready build), so it is a check on the code, not a gate before it.
- **The shell spawns the daemon with `std::process`, not `tauri-plugin-shell`.** Why: no new
  crate and no new capability; the webview still cannot start any process. Undo: revert the PR;
  the app goes back to needing `bun run dev`.
- **New stored data: `~/.agentic-engine/logs/daemon.log` (+ `.log.1`).** The daemon's own
  console output, which already follows the "no secrets, no full prompts at info" rule. Two
  files at most, rotated per launch. Check: skim one after a session for anything that should
  not be there.
- **The bundled daemon never uses `.env`** (`AGENTIC_ENV` is removed when spawning): keys come
  from the Keychain only, as the release design says.
- **The daemon's PATH gets `/opt/homebrew/bin` and `/usr/local/bin`** so stdio MCP connectors
  (`npx`, `uvx`) work from a Finder launch. Those dirs are already on every Homebrew user's PATH.
- **Not done:** restart a crashed daemon (the tray shows ○; restart the app), launch at login,
  signing/notarization, a macOS CI build of the `.app`.
- **Unproven on macOS** (proven on Linux only, see the spec): Lior should run the "Morning
  check" in `dev-runbook.md` ("Build the Mac app").
