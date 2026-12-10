---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (new network-facing path, daemon ↔ overlay behaviour)
spike: spike/claude-code-voice-bridge (PR 190, never merges; demoed live on Lior's Mac 2026-12-10)
---

# Engine as a voice front to Claude Code

## Problem

Lior wants to talk to Engine instead of reading long agent threads: Engine says, briefly and out
loud, what Claude Code said; he answers by voice; Engine passes the answer back. First on a local
Claude Code session, later on the AgenticEngine project itself. It is also his live test of
Engine: a real daily action, not a demo widget.

## Non-goals (phase 1)

- The claude.ai **project chat** (no public API, see below).
- Shipping to other users: custom channels are a research preview behind a dev flag.
- Voice approval of Claude Code tool prompts (see "Approvals").
- Computer use. It stays a separate capability, not this path.

## What exists (checked 2026-12-10 against code.claude.com docs)

| Surface | Read Claude's words | Send the user's words | Verdict |
|---|---|---|---|
| claude.ai Projects (coordinator + threads) | no public API | no public API | not reachable cleanly; Projects are not in the CLI |
| Reverse-engineered sessions API | yes | yes | rejected: undocumented, breaks silently, account risk |
| Computer use on the Claude desktop app | screenshots | typing | fallback only: slow, costly, fragile |
| `claude -p` / Agent SDK | yes | yes | a hidden session Engine owns, not the one Lior sees; dev channels are ignored there |
| **Channels** (MCP server pushing into a running session + reply tool) | yes (`speak`) | yes (`notifications/claude/channel`) | **chosen**: official, same pattern as the Telegram/iMessage bridges |
| Remote Control (`--rc`) | same session on claude.ai/phone | same | combined with channels (demo: works together) |
| Cross-session messaging | replies only from local/RC sessions | yes, also to cloud sessions (one-way) | later bridge toward project threads |

## Decision

Engine is a **channel** of a local, interactive Claude Code session:

```
mic → VoiceSession (STT) ─[target claude_code]→ ClaudeCodeBridge ─/bridge WS→ engine-voice channel ─<channel>→ Claude Code
speaker ← VoiceSession.announce (TTS) ← VoiceHub.announce ← ClaudeCodeBridge ←─ speak frame ─── channel ←─ speak tool ── Claude Code
```

Lior starts Claude Code with
`claude --rc --dangerously-load-development-channels server:engine-voice`
and a `.mcp.json` entry that runs `bun <repo>/packages/daemon/src/bridge/channel.ts`.

### Parts

1. **Channel** (`packages/daemon/src/bridge/channel.ts`): stdio MCP server, capability
   `claude/channel` + one `speak` tool, voice-style `instructions`. It opens **no port**: it is a
   WebSocket client of the daemon's `/bridge`, reading the per-install token from
   `<dataDir>/auth-token` (0600) and the port from `AGENTIC_DAEMON_PORT` (default 7777). It
   reconnects with backoff. A `speak` waits up to 10 s for the daemon's `speak_result`; when
   nothing was spoken the tool result says so ("The user did not hear this"), so Claude never
   believes it was heard when it was not.
2. **`/bridge` gate** (pre-mortem B1): the same token gate as every WebSocket (subprotocol), and
   then **any `Origin` header is refused**. The overlay's allowlist does not apply here: a browser
   always sends Origin, so only a local process that can read the 0600 token file can connect.
   This is stricter than the allowlist for this path, not a weaker variant of it.
3. **Bridge** (`ClaudeCodeBridge`): one channel at a time; a newer one replaces the older (close
   4000). `forward(text)` sends an `utterance`; `speak` frames go to the speech sink.
4. **Routing lives in the daemon's VoiceSession, chosen by the overlay** (pre-mortem B2). The
   overlay sends `voice_target {claude_code|engine}` (voice-wire, additive) per socket. In
   `claude_code` mode a finished turn becomes `bridge_turn` (caption only, the overlay never calls
   the brain) and is forwarded; the turn is closed at once (`endReply`), so the state returns to
   listening while Claude works. No channel → `voice_error bridge_not_connected`.
5. **Speech without a turn** (pre-mortem B2): `VoiceSession.announce(text)` starts a speech job
   with its own id (`cc-N`), not tied to a TurnTaker turn. A second announce while the first is
   still speaking queues after it; barge-in cuts it like any reply. At most 3 sentences per call.
   `VoiceHub.announce` picks the mic-owning session; with no active voice session nothing is
   spoken and the channel reports that to Claude.
6. **Overlay**: palette command "Talk to Claude Code" / "Talk to Engine again" (turns voice on);
   the voice label reads "Claude Code · listening" or "Claude Code (not connected) · …" from
   `bridge_status`.

### Approvals (pre-mortem B3)

Phase 1 does **not** relay Claude Code permission prompts (the channel does not declare
`claude/channel/permission`). Claude Code's own permission mode decides: auto mode (its default)
or the terminal / claude.ai via `--rc`. Lior said on 2026-12-10 that auto mode without prompts is
fine for him. Voice approval needs its own rules (ADR-0022 says only "voice confirmation of that
exact item"); it is a later, separate decision.

## Runtime state shared across parts (gate 2)

- **Channel ↔ Claude Code**: stdio JSON-RPC; channel events are not acknowledged and are dropped
  silently if the session did not register the channel (the label then says "connected" while
  Claude never sees the words: that is why the run instructions name the dev flag).
- **Channel ↔ daemon**: one `/bridge` socket; pending `speak` ids live only in the channel and are
  failed on close or timeout.
- **VoiceSession**: `target` per socket (new socket = engine); the speech job slot is shared by
  brain replies and announcements (an announcement cuts a brain reply; in claude_code mode the
  brain gets no turns). Retraction does not apply to forwarded turns: a pause mid-sentence can
  make two messages, which Claude reads together.
- **Overlay**: keeps the target across voice sessions and re-sends it after `voice_start`.

## Proof

- `packages/daemon/src/bridge/bridge.daemon.test.ts`: real daemon, real channel class over a real
  `/bridge` socket, real `/voice` socket with the --fake worker: gates (401, 403 for any Origin),
  spoken turn → `notifications/claude/channel` and `bridge_turn` (no `user_turn`), `speak` → TTS
  audio with a `cc-` id, speak with no voice session → "not heard", disconnect → status + error.
- Unit tests: bridge replace/forward/speak_result; channel timeout/close/not-connected; session
  announce queue and barge-in; target routing; overlay controller and palette command.
- **Unproven, needs Lior's Mac**: the in-app flow end to end (mic → Claude Code → Engine voice),
  the label, and how long answers feel by voice.

## Risks

- Research preview: flags or the contract may change; the channel is one file.
- `--dangerously-load-development-channels` is needed until the channel is on an allowlist.
- Phase 2 (this project's chat via a "voice desk" thread on the Mac) is not designed yet.
