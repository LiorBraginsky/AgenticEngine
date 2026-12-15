# Agent decisions 2026-12-15

## External agents parked behind a switch (branch `claude/project-thread-2fxtkz`)

- **Decision (the owner's):** the external-agent feature (Claude Code bridge, headless `claude`, project
  discovery, voice approvals) is OFF by default. Off registers nothing: no tools, no `/bridge` (404), no
  discovery, no `claude-workspace`, no approval socket. On: `AGENTIC_EXTERNAL_AGENTS=1` or `externalAgents: true`.
- **Why:** it started `claude` with permission-mode auto, read other tools' folders in HOME without consent,
  and the child could read the master token. It stays off until it has protection.
- **Unproven, try live on macOS:** the packaged app from a clean build: the brain never offers Claude Code;
  switching the voice pill to Claude Code shows "not connected" and says it could not be reached.
