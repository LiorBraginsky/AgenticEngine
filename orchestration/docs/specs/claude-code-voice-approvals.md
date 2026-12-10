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
- **What is said is exactly what is approved** (review B1). Only known tools are
  voice-approvable, and each may carry only the input keys listed for it: Bash (`command` said;
  `description`, `timeout` quiet), Edit / MultiEdit / Write / NotebookEdit (the path said; the
  new content quiet: accepted risk). The question is "Claude Code wants to run the command
  <command>." or "… to edit|write the file <path> in the project | <absolute path>, outside the
  project folder." The raw value must be at most 160 characters in the grammar below (so no
  newline, tab, quote, pipe, chain, redirect, `$`, backtick, `= : , @ + %`), the input must parse
  in full (a cut input is denied), and the voice path's sentence
  splitter and markdown stripping must leave the sentence unchanged and whole. Commands must fit a
  small grammar where every token sounds unique (lowercase words; "/" and "." inside a token;
  flags "-x" / "--word" said "flag x" / "double flag word"; arguments separated by the spoken word
  "space"; no uppercase, no dash inside a word, no words like "dash"/"slash"/"dot"/"flag"/"space"). Punctuation is
  spelled out ("rm dash rf slash tmp", "src slash main dot ts"), so every character that runs is
  heard. Paths with `.`/`..` segments and writes to .claude/, .git/, .mcp.json, .vscode/, .husky/,
  `*rc` files or shell profiles are denied. Otherwise the
  request is **denied** with a message telling Claude to split it into plain steps. Any other tool
  (MCP tools, WebFetch, …) is denied.
- **Only an answer to a question that was heard counts** (review B2). The question is spoken
  alone (it cuts Claude's narration, never queues behind it). The answer window opens when its
  audio has finished playing (`playbackEndsAt`) plus a 300 ms margin; only a turn the user
  **began** after that is an
  answer (TurnTaker now reports each turn's `startedAt`). While a question waits, every other
  Claude Code turn is swallowed (never sent to Claude). A question cut by barge-in is said
  again, at most twice, then denied.
- Yes = the whole short utterance is a yes word (en/uk/ru) plus fillers ("yes please", "так,
  роби"); no = any no word without a yes. Anything else: asked once more (and heard again), then
  denied. No answer within 2 minutes of hearing it, voice off, a second prompt while one waits,
  the engine_approve connection closing (Claude Code exited), Engine stopping, a socket error or a
  bad answer: deny. The model cannot answer: only a spoken user turn reaches it (ADR-0022's
  "model can never approve").
- An allow echoes the original input as `updatedInput` (CLI 2.1.86–2.1.206 reject an allow
  without it).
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
