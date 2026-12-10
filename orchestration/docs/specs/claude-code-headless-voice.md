---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (Engine starts a local agent process with file access; new kind of stored setting)
extends: claude-code-voice-bridge.md (phase 1, PR 197)
---

# Talk to Claude Code with no terminal (phase 1b)

## Problem

Lior (2026-12-10): "I just want to talk to the agent by voice. Connect to Claude Code yourself, so I
don't open terminals." Phase 1 needs a terminal: the engine-voice channel registers only in an
interactive `claude` started with `--dangerously-load-development-channels`, and that start always
shows three terminal dialogs (folder trust, `.mcp.json` server consent, dev-channels warning;
code.claude.com/docs/en/channels-reference, checked 2026-12-10). Pressing them from code would be a
bypass of Claude Code's own safety prompts, so we do not.

## Decision

When the voice target is Claude Code and no engine-voice channel is connected, the daemon itself
runs Claude Code **headless**: the user's own installed, unmodified `claude` binary, as

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --permission-mode auto --permission-prompts none --append-system-prompt <voice rules>
```

in the configured folder. One long-lived process per daemon; each finished spoken turn is one
`{"type":"user", ...}` line on its stdin; each `result` line's text is spoken through the existing
`VoiceHub.announce` path (same queue, barge-in and captions as phase 1). `claude -p` shows no
dialogs and needs no TTY (docs: headless). A channel, when connected, still wins (phase 1 path kept).

- **Folder**: `settings.json` `claudeCode.folder` (absolute path, optional). Unset means
  `<dataDir>/claude-workspace`, created on first use (0700), so it works with zero setup. A Settings
  field is a follow-up for the Settings thread (this PR does not touch the redesign's files).
- **Binary**: `AGENTIC_CLAUDE_BIN`, else `claude` on PATH, else `~/.local/bin/claude` (native
  installer), `/opt/homebrew/bin/claude`, `/usr/local/bin/claude`. Not found → the turn gets a
  spoken/visible error saying to install Claude Code; nothing else happens.
- **Session continuity**: the `session_id` from `system/init` is kept in memory. If the process
  exits, the next turn starts it again with `--resume <id>`. Engine says nothing about the id
  aloud; it is logged at info level (an id, not content) so Lior can `claude --resume` it.
- **Permissions**: auto mode; `--permission-prompts none` denies anything that would have needed a
  person, instead of hanging. Voice approval (`--permission-prompt-tool`) is a later phase.
- **No `--bare`**: bare mode never reads the subscription sign-in. So, as in any `claude -p`
  run, a configured folder's own hooks and `.mcp.json` servers run without a trust prompt; the
  default workspace has none. `/` and the home folder are refused as the workspace. Needs CLI
  ≥ 2.1.259 (`--permission-prompts`).
- **Environment**: the child gets a minimal env (HOME, USER, LOGNAME, SHELL, LANG, LC_*, TMPDIR,
  PATH with the user bin dirs added). No `AGENTIC_*` (daemon token, ports) and no provider keys
  from the daemon's env leak into it.
- **State**: `working` from a forwarded turn until its `result`; then `idle`. Exposed only as the
  existing `bridge_status.connected` meaning "a turn can be forwarded" (channel connected, or the
  binary was found). No wire change.

## Policy check (coordinator ask, 2026-12-10)

code.claude.com/docs/en/legal-and-compliance, "Authentication and credential use" (read
2026-12-10): third parties may not offer Claude.ai login in their apps, nor collect, store or
intermediate subscription credentials/tokens (this includes OAuth through the Agent SDK). The same
section says it does **not** prevent "an end user from signing in to the unmodified Claude Code
binary with their own Claude subscription". This design keeps to that line:

- Engine runs the user's own install of the unmodified binary; it never bundles or preinstalls it
  (bundling would need the Commercial Terms).
- Sign-in happens only in Anthropic's own flow (`claude` → `/login`); Engine never reads, stores or
  passes tokens. A user who configured an API key in their CLI gets that instead.
- No Agent SDK with OAuth.
- The command is plain-text descriptive ("Talk to Claude Code"), no logo, no implied endorsement.

Residual risk: the page also says developers building products "should use API key
authentication". Engine does not route the request itself, but a stricter reading is possible.
The feature stays opt-in (voice target switch), and the README must say it uses the user's own
Claude Code install and plan. Re-check the page before any public release.

## Non-goals

Claude.ai project threads, voice approvals, showing the headless session on claude.ai (`--rc` is
not used with `-p`), a Settings UI field, computer use.

## Runtime state shared (gate 2)

VoiceSession (target, `bridge.connected`, `forward`), ClaudeCodeBridge (channel socket, headless
runner), HeadlessClaudeCode (process, session id, pending turns), VoiceHub.announce (speech
queue). The producer → consumer test runs a fake `claude` executable through the real daemon
`/voice` path and checks the spoken `cc-` speech.

## Unproven (needs Lior's Mac)

Real `claude -p` stream-json input format and `--permission-prompts none` on his CLI version;
subscription login picked up by a GUI-started daemon; latency; how auto mode behaves in the
workspace folder.
