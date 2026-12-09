# Early session_ack: long turns are not cut by the overlay

Status: accepted by Lior 2026-12-09 ("Так, го" to the daemon↔overlay contract change; he also
allowed merging without him overnight). Lane: heavy (behaviour shared by daemon and overlay).

## Problem

The daemon sent every envelope of a turn (session_ack, tool_call, session_end) only when the
model was done. The overlay fails a turn when no envelope arrives within 30 s
(`DEFAULT_HANDSHAKE_TIMEOUT_MS`). Since PR #144 the daemon lets long but active model work run
(up to the 600 s backstop) and ends a silent one itself (20 s / 60 s stall watch), so the overlay's
30 s limit was the remaining place that cut long work.

## Change

1. **Daemon.** `AgentProvider.advance` takes optional `hooks.emitEarly(envelope)`. index.ts passes
   one that sends on the turn's socket. The llm provider emits `session_ack` through it on
   `session_start`, before the model call, and drops session_ack from its final `outbound`. A
   provider that ignores hooks (the frozen mock) keeps the old bundled order.
2. **Overlay.** On the first matching session_ack, `ConnectionManager` replaces the handshake
   timer with a turn timer, `DEFAULT_TURN_TIMEOUT_MS` = 11 min (> the daemon's 600 s backstop), and
   fires the new optional `RunSessionOptions.onAck`. A later duplicate ack is ignored. A reply
   that already disarmed the timer is not re-armed.

No envelope shape changes; `packages/protocol` and `advanceMockAgent` are untouched.

## Shared runtime state

- Order on the wire: session_ack, then (later) tool_call, session_end. Unchanged for the overlay;
  only the time between ack and the rest grows.
- The overlay's pending `SessionContext` and its one timer: handshake until ack, turn after ack.
- A socket close mid-turn still settles the turn as cancelled (unchanged); the daemon still flushes
  the partial turn on close.

## Failure modes

- Daemon hangs after ack: overlay fails the turn after 11 min (HandshakeTimeoutError, same UI).
- Provider silent: daemon sends session_end{error} after 20 s / 60 s; overlay shows the error.
- Old daemon + new overlay: no early ack; the bundled ack arrives right before the reply, so the
  turn timer is armed for an instant and the reply disarms it. Behaviour as before (30 s limit).

## Proof

- Unit: llm provider emits ack before the model call and not again (success and error).
- Unit: ConnectionManager swaps 30 s → 11 min on ack, ignores a duplicate ack, fails after the
  turn timer.
- Producer → consumer: `apps/overlay/src/ws/early-ack.realio.test.ts` runs the real daemon, the
  real llm provider with a held model, and the real ConnectionManager over a real socket; the
  overlay sees the ack while the model is still working.
