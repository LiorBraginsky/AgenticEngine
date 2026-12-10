---
status: proposed
date: 2026-12-10
lane: heavy (new network-facing surface, voice approval of tool use, daemon ↔ overlay behaviour)
spike: spike/claude-code-voice-bridge (spikes/claude-code-bridge/, never merges)
---

# Engine as a voice front to Claude Code

## Problem

Lior wants to talk to Engine instead of reading long agent threads: Engine tells him, out loud and
briefly, what Claude Code said, he answers by voice, Engine passes the answer back. First on a test
Claude Code session, then on the AgenticEngine project itself. It is also his live test of Engine:
a real, daily, meaningful action rather than a demo widget.

## Non-goals

- Reading or posting in the claude.ai **project chat** in this phase (no API, see below).
- Shipping this to other users (custom channels are a research preview behind a dev flag).
- Replacing typing in Claude Code. Engine is an extra front, the terminal and claude.ai stay live.
- Computer use. It is the last-resort fallback, not the design.

## What exists (checked 2026-12-10 against code.claude.com docs)

| Surface | Read Claude's words | Send Lior's words | Verdict |
|---|---|---|---|
| claude.ai Projects (coordinator + threads) | no public API | no public API | not reachable cleanly; Projects are not in the CLI |
| Reverse-engineered sessions API (community repos) | yes | yes | rejected: undocumented, breaks silently, account risk |
| Computer use on the Claude desktop app | screenshots/AX | typing | fallback only: slow, costly, fragile |
| `claude -p` / Agent SDK (stream-json) | yes | yes | works, but Engine would own a hidden session: not the one Lior sees on claude.ai; dev channels are ignored there |
| **Channels** (MCP server that pushes into a running session + reply tool + permission relay) | yes (`speak` tool) | yes (`notifications/claude/channel`) | **chosen**: official, documented, same pattern as the Telegram/iMessage bridges |
| Remote Control (`--rc`) | the same session on claude.ai/phone | same | combined with channels so Lior can also read/type |
| Cross-session messaging (`SendMessage`, inbox socket) | replies only from local/RC sessions | yes, also to cloud sessions (one-way) | the later bridge toward project threads |

## Decision

Engine is a **channel** in a local, interactive Claude Code session on Lior's Mac:

```
Lior ─voice→ Engine voice pipeline (STT) ─utterance→ engine-voice channel ─<channel>→ Claude Code
Lior ←voice─ Engine TTS ←speak─────────────────────── engine-voice channel ←speak tool── Claude Code
                       ←permission prompt / verdict→ (relay, gated, see Approvals)
```

Claude Code is started by Lior as
`claude --rc --dangerously-load-development-channels server:engine-voice`
(the dev flag is required while the custom channel is not on the allowlist; `--rc` keeps the
session visible on claude.ai and the phone).

### Phase 1 (product, after the Mac demo of the spike)

1. **No new listener.** The channel process becomes a *client* of the daemon: it connects to a new
   `/bridge` WebSocket on the existing daemon port with the per-install token (same token, Origin
   allowlist and 127.0.0.1 binding as `/voice`). The spike's own HTTP listener is dropped.
2. **Routing in the daemon.** A `ClaudeCodeBridge` holds at most one connected channel. While the
   user has switched Engine to "Claude Code" mode (palette command + voice phrase), a finished
   spoken turn goes to the bridge as an utterance instead of to Engine's brain. A `speak` from
   the bridge is spoken through the existing VoiceSession (same TTS, barge-in, captions). Out of
   that mode, `speak` events are queued and announced only under ADR-0022's speak-first rules.
3. **Spoken style** comes from the channel `instructions` (1-3 sentences, no markdown, his
   language, ask instead of guessing). If Claude returns something long, Engine says the first
   sentences and offers "детальніше?"; no second model call in phase 1.
4. **Approvals.** A relayed tool prompt is spoken *and* shown as a first-party approval card. A
   spoken yes counts only under ADR-0022 §approval: the very next utterance, within 2 minutes,
   a clear yes/так. Anything else is deny. Destructive tool names (Bash with rm/push, Write outside
   the folder) need the card tap, not voice. Verdicts carry the five-letter id and are single use.
5. **Privacy.** No utterance, reply or preview text in logs; the channel sees only what Lior said.

### Phase 2 (this project's chat)

Ask the coordinator to run a "voice desk" thread **on Lior's Mac** through Remote Control: a
local thread loads the Mac's MCP servers, so it can use Engine's tools (`speak`, `listen`) and its
own project tools (read chat, read threads, message coordinator). To verify first: whether a
Remote-Control-spawned project thread can load a development channel (if not, the desk uses
Engine as a plain MCP server and asks for input with a blocking `listen` tool). Known limit: what
the desk relays to the coordinator is a Claude's message, not Lior's; approvals still need his tap.

## Runtime state shared across parts

- Channel ↔ Claude Code: stdio JSON-RPC; events are not acknowledged; dropped silently if the
  session did not register the channel (so Engine must show "not connected" from its own side).
- Channel ↔ daemon: one WS, token-gated; reconnects when either restarts.
- Daemon: bridge mode flag, open permission ids (single use), the VoiceSession speaking queue
  shared with Engine's own replies (Claude Code speech must not interleave with a brain reply).

## Proof

- Spike: `bun test spikes/` drives the real channel process from both sides (4 tests, green).
- Unproven, needs Lior's Mac (README of the spike, ~3 minutes): a real session registers the
  custom channel; Claude calls `speak` every turn; `--rc` + dev channel together; latency.
- Phase 1 will add a daemon test with a fake channel client on `/bridge` → VoiceSession `speak`,
  and the old-parser test is not needed (no protocol change: `/bridge` is a separate wire).

## Risks

- Research preview: flag names or the contract may change; keep the channel ~1 file.
- Voice approval is the biggest risk; phase 1 keeps the tap for destructive tools.
- An ungated channel is a prompt-injection path; only the token-holding daemon can send.
