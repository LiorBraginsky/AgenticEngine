---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (approval gate for an agent with file/shell access; new local IPC socket)
extends: claude-code-headless-voice.md (PR 198)
---

# Approve Claude Code's permission prompts by voice

## Problem

Headless Claude Code (PR 198) runs with `--permission-prompts none`: anything that needs a person
(a `git push`, a write outside the folder, an `ask` rule) is silently denied. Lior should be able to
say "yes" or "no" instead.

## Decision

- The daemon runs headless Claude Code with `--mcp-config <dataDir>/run/cc-approve-mcp.json
  --permission-prompt-tool mcp__engine_approve__approve` (documented CLI contract: the tool returns
  one text block `{"behavior":"allow"}` or `{"behavior":"deny","message":…}`, no structuredContent).
- `engine_approve` (bridge/approve-server.ts) is a stdio MCP server Claude Code starts from that file:
  `bun approve-server.ts` from source, or the compiled daemon with `--engine-approve-server`
  (same pattern as the Engine examples server). It forwards each prompt to the daemon over a
  **Unix socket** `<dataDir>/run/cc-approve-<pid>.sock` (dir 0700, socket 0600, per-run 48-hex
  secret compared in constant time). No TCP listener, no new HTTP/WS endpoint.
- The daemon says: "Claude Code wants to <run a command: git push | use Edit on src/main.ts | use
  github create_issue>. Say yes or no." The user's **next spoken turn in Claude Code mode** is the
  answer and is never sent to Claude. Yes = the whole short utterance is a yes word (en/uk/ru) plus
  fillers ("yes please", "так, роби"); no = any no word without a yes. Anything else: asked once
  more, then denied. No answer in 2 minutes, voice off, a second prompt while one waits, Engine
  stopping, a socket error or a bad answer: deny. The model cannot answer: only a spoken user turn
  reaches it (ADR-0022's "model can never approve").
- If the socket or config can't be created, the run falls back to `--permission-prompts none`.

## Non-goals

An on-screen Allow/Deny card (follow-up; overlay shows the question as a caption), "always allow"
rules, approvals for the engine-voice channel path (phase 1), approvals in Engine mode.

## Runtime state shared (gate 2)

VoiceSession.toBridge → ClaudeCodeBridge.consumeAnswer → VoiceApprovals (pending, timer, reasked);
ApprovalHost (socket, secret) ↔ engine_approve child (env from the MCP config) ↔ Claude Code;
VoiceHub.announce (question speech queue). headless.daemon.test.ts runs the real chain with a fake
`claude` that starts engine_approve from the real config.

## Unproven (needs Lior's Mac)

The real CLI calling the prompt tool in auto mode (which prompts reach it), MCP server start time,
the compiled `--engine-approve-server` path in the .app, recognition of a short "yes"/"так".
