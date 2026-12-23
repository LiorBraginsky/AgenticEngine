---
status: accepted
date: 2026-06-10
last-revised: 2026-12-08
deciders: [owner]
tags: [adr, connection, websocket, threads]
---

# ADR-0014: Connection model: one persistent connection per host, close = dismiss, client-minted thread ids

## Status

`accepted` (the owner, 2026-06-12), implemented. Revised 2026-12-08 to the current state. Session
**resume after a dropped connection** (needed for mobile and for long voice sessions) is added by
[[0018-portable-engine-core]] and will change decision 2 when it is built.

## Context

Multi-turn threads, an explicit "the user is done" signal for distillation, and engine-initiated
sessions all need a connection that outlives a single turn.

## Decision

1. **One persistent WebSocket per running host.** Many sessions (turns) flow over it. The host
   reconnects with backoff after drops (Engine restart, sleep/wake); sessions in flight at
   disconnect are treated as cancelled. A task is not a session: it belongs to the daemon and a
   disconnect does not cancel it ([[0026-tasks-saved-steps-policy-permissions]]).
2. **Dismiss = connection close.** When the host's socket closes, the Engine runs the
   consolidation hook (distillation) for the active thread on that connection.
3. **Client-minted thread ids.** The host mints the `thread_id` (`crypto.randomUUID()`) and sends
   it with each `session_start`; the Engine **adopts** an unknown, UUID-shaped id through the single
   `createThread` write path. Non-UUID values are ignored and the Engine mints its own. A new
   conversation is a `session_start` without `thread_id`. `session_id` is always minted by the
   Engine.
4. **Engine-initiated sessions.** The host routes incoming envelopes by `session_id`; an unsolicited
   `session_ack` opens a new session context (used by the scheduler, [[0022-proactivity-permission-ladder]]).
   Unknown `session_id` tool calls are dropped. Concurrency limit: 3 live sessions per host.
5. The connection is protected by the per-install token and Origin allowlist
   ([[0013-daemon-memory-write-http-surface-caller-auth]]).

## Consequences
- Distillation has an unambiguous trigger.
- Lifecycle bugs live for a whole app run, not one turn; reconnect and multiplexing need tests.
- With an open voice session, "close = dismiss" is too coarse: the voice ADR's explicit session end
  ([[0020-realtime-voice-conversation]]) becomes the dismiss signal once built.

## Related
[[0012-conversation-and-memory-model]] · [[0018-portable-engine-core]]
