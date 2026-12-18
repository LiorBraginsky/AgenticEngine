import { parseEnvelope, type Envelope } from "@agentic/protocol";
import { type AgentProvider, buildOrdinalMap, type MemoryTurnSlice, type ProviderInput, type ProviderSessionState, withRememberedIndex } from "../domains/providers/index.js";
import { type ConsolidationHook, type IdleConsolidator, memDebug, previewStr, type ThreadLifecycle } from "../domains/memory/index.js";
import type { BrainToolDetector } from "../domains/models/index.js";
import type { ReplyTap, ReplyTextEvent, VoiceHub } from "../domains/voice/index.js";
import type { ExternalAgents } from "./features.js";
import type { TurnTrace } from "@agentic/kernel";
import { trackPending } from "./lifecycle.js";

const sessions = new Map<string, ProviderSessionState>();
/** The provider each multi-step session started on, so a Settings switch mid-session (e.g. a
 *  pending picker) still finishes on it. Same lifetime as `sessions`. */
const sessionProviders = new Map<string, AgentProvider>();
/** thread-forget 2e §0.5 [critic MAJOR-1]: module-level refcount registry (matches `sessions`).
 * refcount because two sockets can adopt one thread. inc on first session_start-bind, dec per
 * touched id on close. isThreadLive rides MemoryHttpDeps (daemon-internal — NOT the wire). */
export const liveThreads = new Map<string, number>();
export type SocketData = {
  sessionIds: Set<string>;
  activeThreadId?: string;
  dismissedThreadIds?: Set<string>;
  // CM-03: every durable thread this connection touched (one per session_start).
  // close(ws) dismisses each not-yet-dismissed one. A single value (activeThreadId)
  // is insufficient — a same-socket thread switch must dismiss BOTH on close (spec §3.2).
  touchedThreadIds?: Set<string>;
  /** thread-forget 2e (chunk-02 review MAJOR-1): set as the FIRST statement in close(ws).
   * The message handler is async and can still be suspended inside `await lifecycle.beginTurn`
   * (parked on memoryProvider.retrieve()/whenIdle) when close() fires and runs its decrement
   * loop to completion — landing an increment AFTER the decrement would strand liveThreads at
   * a permanently-nonzero refcount (thread stuck 409 until daemon restart). The increment site
   * checks this flag and skips (both the increment AND the touched.add) once the socket is closed. */
  closed?: boolean;
  /** voice-in-app-v1: set at upgrade for `/voice` sockets; their frames go to the VoiceHub only. */
  voice?: true;
  /** claude-code-voice-bridge: set at upgrade for `/bridge` sockets (the engine-voice channel). */
  bridge?: true;
};

function send(ws: { send(data: string): number }, out: Envelope): void {
  // Outbound is validated against the frozen contract too (defence in depth).
  const check = parseEnvelope(out);
  if (check.kind !== "ok") {
    console.error("[daemon] refusing to send invalid outbound message", check);
    return;
  }
  ws.send(JSON.stringify(out));
}

const REDUCER_INPUT_TYPES = new Set(["session_start", "tool_result", "tool_cancel"]);

/** A socket as the handlers below use it (Bun's ServerWebSocket satisfies it). */
interface DaemonSocket {
  readonly data: SocketData;
  send(data: string): number;
  close(code?: number, reason?: string): void;
}

/** What the socket handlers read from the running daemon (startDaemon builds it). */
export interface SocketDeps {
  voiceHub: VoiceHub;
  external: ExternalAgents | undefined;
  lifecycle: ThreadLifecycle;
  idleConsolidator: IdleConsolidator;
  hook: ConsolidationHook;
  pendingDismisses: Set<Promise<unknown>>;
  toolDetector: BrainToolDetector | undefined;
  replyTap: ReplyTap;
  trace: TurnTrace;
  providerModel: WeakMap<AgentProvider, string | null>;
  activeProvider: () => AgentProvider;
  memoryActionsActive: () => boolean;
}

export function createSocketHandlers(deps: SocketDeps) {
  const { voiceHub, external, lifecycle, idleConsolidator, hook, pendingDismisses, toolDetector, replyTap, trace, providerModel } = deps;
  return {
    open(ws: DaemonSocket) {
      if (ws.data.voice) voiceHub.opened(ws); // voice-in-app-v1
      if (ws.data.bridge) external?.bridge.open(ws); // claude-code-voice-bridge
    },
    async message(ws: DaemonSocket, raw: string | Buffer) {
      if (ws.data.voice) return voiceHub.message(ws, raw); // voice-in-app-v1
      if (ws.data.bridge) return external?.bridge.message(ws, raw); // claude-code-voice-bridge
      let json: unknown;
      try {
        json = JSON.parse(typeof raw === "string" ? raw : raw.toString());
      } catch {
        console.error("[daemon] non-JSON frame ignored");
        return; // never throw / crash
      }
      const parsed = parseEnvelope(json);
      if (parsed.kind !== "ok") {
        console.error("[daemon] inbound not in frozen contract:", parsed.kind);
        return; // graceful: unknown type / invalid body ignored, no crash
      }
      const msg = parsed.message;
      if (!REDUCER_INPUT_TYPES.has(msg.type)) return; // session_ack/tool_call/session_end inbound = no-op

      const inbound = msg as ProviderInput;
      // The provider this turn runs on, even if Settings swap it while the turn awaits; a
      // continuing session stays on the provider it started on.
      const turnProvider =
        (inbound.type === "session_start" ? undefined : sessionProviders.get(inbound.session_id)) ?? deps.activeProvider();
      const turnMemoryActions = deps.memoryActionsActive();
      // Still unknown (Ollama was not running yet)? Ask again; the answer serves the next turn.
      if (inbound.type === "session_start") toolDetector?.kick();

      // Resolve the durable thread for THIS turn BEFORE the provider runs.
      // session_start → from inbound.thread_id (or mint). Later turns →
      // via the session_id→thread_id binding recorded after the provider minted it.
      let turnThreadId: string | undefined;
      let priorState: ProviderSessionState | undefined;
      let hydratedCount = 0;
      if (inbound.type === "session_start") {
        const begin = await lifecycle.beginTurn(inbound);
        turnThreadId = begin.threadId;
        ws.data.activeThreadId = turnThreadId;
        idleConsolidator.cancel(turnThreadId); // talking again: distill once it is quiet
        // CM-03: remember this thread so close(ws) can dismiss every active thread
        // on the connection (not just the last one).
        // thread-forget 2e (chunk-02 review MAJOR-1): `!ws.data.closed` guards against the
        // stranded-refcount race — close(ws) can run its decrement loop to completion WHILE
        // this handler was suspended above (inside beginTurn's await), landing here AFTER
        // close() already ran. Skip BOTH the touched.add and the increment in that case —
        // a socket that already closed must never strand a refcount.
        if (turnThreadId && !ws.data.closed) {
          const touched = (ws.data.touchedThreadIds ??= new Set<string>());
          // Increment ONLY on FIRST bind of this thread by this socket (Set dedupes; guard prevents a
          // same-socket double-count). Refcount because two sockets can adopt one thread (§0.5).
          if (!touched.has(turnThreadId)) {
            touched.add(turnThreadId);
            liveThreads.set(turnThreadId, (liveThreads.get(turnThreadId) ?? 0) + 1);
          }
        }

        // 2c-02 (ADR-0016 decision 3): index the first-N `[remembered]` messages
        // and build the ordinal→factId map ONLY when the active provider consumes
        // the memory-action-tool capability (memoryActionsActive). Gated on
        // begin.injectedFactIds — the EXACT post-filter `live` slice retrieve()
        // injected this turn (never raw DB rows, never LLM-echoed ids — D3a/D3b).
        let priorMessages = begin.priorMessages;
        let memoryActionSlice: MemoryTurnSlice | undefined;
        if (turnMemoryActions && begin.injectedFactIds.length > 0) {
          const n = begin.injectedFactIds.length;
          priorMessages = priorMessages.map((m, idx) =>
            idx < n ? { ...m, content: withRememberedIndex(m.content, idx + 1) } : m,
          );
          memoryActionSlice = { threadId: turnThreadId, ordinalMap: buildOrdinalMap(begin.injectedFactIds) };
        } else if (turnMemoryActions) {
          // remember-with-no-target still needs a threadId for provenance.
          memoryActionSlice = { threadId: turnThreadId, ordinalMap: new Map() };
        }

        hydratedCount = priorMessages.length;
        // Hydrate the thread tail into the messages[] seam (provider.ts:5).
        // phase:"done"/session_id:"" are don't-cares on start — every provider
        // reads only `.messages`; the mock adapter maps a session_start to a
        // fresh reducer call regardless of this phase.
        // review FIX 2: attach the slice whenever it exists, even with EMPTY
        // priorMessages (a brand-new thread's first "remember X" — no injected
        // facts, no tail). Before this fix, `priorMessages.length === 0` dropped
        // the whole `priorState` (and with it `memoryActionSlice`, carrying the
        // REAL threadId) → the provider's `turnCtx.threadId` fell to the ""
        // defensive floor → provenance `"thread:"` + an invisible audit row
        // (ADR-0016 dec-4(e) audit-visibility guardrail + spec §3.9). Passing an
        // empty-`messages` state with the slice is behavior-neutral otherwise.
        priorState = (priorMessages.length || memoryActionSlice)
          ? {
              phase: "done",
              session_id: "",
              messages: priorMessages,
              rememberedCount: begin.injectedFactIds.length,
              ...(memoryActionSlice ? { memoryActionSlice } : {}),
            }
          : undefined;
      } else {
        priorState = sessions.get(inbound.session_id);
        turnThreadId = lifecycle.threadForSession(inbound.session_id);
      }

      // D-v2-08 inject log (env-gated): the ACTUAL prior context this turn hands
      // the agent — distinguishes "fact retrieved" from "fact present THIS turn".
      // A known-thread turn (turn 2+) shows the conversation tail with NO
      // [remembered] entries → the structural reason a follow-up recall misses.
      memDebug("inject", {
        threadId: turnThreadId,
        turnType: inbound.type,
        userText: previewStr(inbound.type === "session_start" ? (inbound.text ?? "") : ""),
        priorContext: (priorState?.messages ?? []).map((m) => ({
          role: m.role,
          preview: previewStr(m.content),
        })),
      });

      // The provider acks a session_start before its model call (overlay turn timer).
      // voice: the reply text streams to the voice session (speak the first sentence early).
      const tapId = inbound.type === "session_start" ? inbound.client_session_id : undefined;
      const turnStarted = Date.now();
      const result = await turnProvider.advance(priorState, inbound, {
        emitEarly: (env) => send(ws, env),
        ...(tapId && voiceHub.enabled ? { onReplyText: (ev: ReplyTextEvent) => replyTap.publish(tapId, ev) } : {}),
        ...(turnThreadId !== undefined && inbound.type === "session_start" ? { threadId: turnThreadId } : {}),
        ...(tapId ? { clientSessionId: tapId, ...(voiceHub.enabled ? { turnKept: () => voiceHub.turnKept(tapId) } : {}) } : {}),
      });

      // One entry per user turn (its first answer); a later step of the same turn (tool_result,
      // tool_cancel) is recorded only when it fails, so a failure is never hidden behind it.
      if (inbound.type === "session_start" || !result.ok) trace.record({
        kind: "answered",
        agent: turnProvider.id,
        model: providerModel.get(turnProvider) ?? null,
        ok: result.ok,
        ms: Date.now() - turnStarted,
        ...(result.modelCalls !== undefined ? { calls: result.modelCalls } : {}),
        ...(result.ok ? {} : { error: result.error.kind }),
      });
      if (!result.ok) {
        console.error("[daemon] provider typed error:", result.error);
      } else if (result.finalText) {
        // Length only: the reply can carry memory contents, and the packaged app keeps this
        // output in <dataDir>/logs/daemon.log (guardrail: no prompts/memory at info level).
        console.log(`[daemon] agent final text (${result.finalText.length} chars)`);
      }

      // The overlay may already hold an early ack, so the turn's envelopes (session_end)
      // must go out even if the bookkeeping below throws; otherwise it waits for its turn
      // timer. The failure is logged (message only, never turn content).
      try {
        const sid = result.nextState.session_id;
        if (sid) {
          // bindSession is called on every advance that returns a sid, but
          // hydratedCount is only meaningful on the session_start advance (the
          // first message of a session). For non-session_start messages, the
          // binding already exists (set during the session_start advance) and
          // we must NOT overwrite the stored hydratedCount with 0.
          if (turnThreadId && inbound.type === "session_start") lifecycle.bindSession(sid, turnThreadId, hydratedCount);
          if (result.nextState.phase === "done") {
            // ── §7.1 behavioral change: flush the turn to the durable thread,
            //    THEN drop RAM (was a bare sessions.delete(sid) at index.ts:70).
            const threadId = lifecycle.threadForSession(sid) ?? turnThreadId;
            if (threadId) {
              lifecycle.endTurn(threadId, sid, result.nextState.messages);
              if (!ws.data.closed) idleConsolidator.touch(threadId); // a closed socket's dismiss distills it
            }
            sessions.delete(sid);
            sessionProviders.delete(sid);
          } else {
            sessions.set(sid, result.nextState);
            sessionProviders.set(sid, turnProvider);
            ws.data.sessionIds.add(sid);
          }
        }
      } catch (err) {
        console.error("[daemon] post-turn bookkeeping failed:", err instanceof Error ? `${err.name}: ${err.message}` : "non-Error thrown");
      }
      for (const out of result.outbound) send(ws, out);
    },
    async close(ws: DaemonSocket) {
      // thread-forget 2e (chunk-02 review MAJOR-1): FIRST statement, always. A message
      // handler invocation can still be suspended (parked inside beginTurn's await) when
      // this fires; setting the flag NOW — before anything else — lets that suspended
      // handler see it the moment it resumes, so it never strands a liveThreads refcount.
      ws.data.closed = true;
      if (ws.data.voice) return voiceHub.close(ws); // voice-in-app-v1
      if (ws.data.bridge) return external?.bridge.close(ws); // claude-code-voice-bridge
      // ── S1 partial-turn flush (UNCHANGED): persist any in-flight turn's delta
      //    before dropping RAM, so the distiller (below) sees the final turn.
      for (const sid of ws.data.sessionIds) {
        const session = sessions.get(sid);
        const threadId = lifecycle.threadForSession(sid);
        if (session && threadId && session.messages.length > 0) {
          try {
            lifecycle.endTurn(threadId, sid, session.messages);
          } catch (err) {
            console.error("[daemon] partial-turn flush error on disconnect (sid:", sid, "):", err);
          }
        }
        sessions.delete(sid);
        sessionProviders.delete(sid);
        lifecycle.forgetSession(sid);
      }

      // §0.5 live-registry decrement — release EVERY thread this socket incremented. Fail-closed: a
      // missed decrement = a permanently-unerasable thread (annoying, not unsafe; §4 item 6), so this
      // runs unconditionally, independent of the dismiss batch below. Symmetric with the inc guard
      // (one inc per touched id ⇒ one dec per touched id). Module map is UUID-keyed → daemon-instance
      // safe (like `sessions`); a daemon restart clears it (fail-open on restart).
      for (const id of ws.data.touchedThreadIds ?? []) {
        const n = (liveThreads.get(id) ?? 0) - 1;
        if (n <= 0) liveThreads.delete(id);
        else liveThreads.set(id, n);
      }

      // ── CM-03: dismiss = close(ws). After the flush, consolidate EVERY active
      //    (not-yet-dismissed) thread on this connection (spec §3.2; ADR-0014 d.2).
      //    dismiss ⇒ persist + distill (ADR-0012): the thread is NOT deleted.
      //    v2-03 incremental: handler fires once with the batch; the distiller runs N
      //    independent per-thread incremental distills (§3.3 D-V3e).
      //    B1 discipline: the whole batch is non-fatal — log, never crash, never block
      //    cleanup. finally always records all ids so a failed batch never retry-loops.
      const toDismiss = [...(ws.data.touchedThreadIds ?? [])].filter(
        (id) => !ws.data.dismissedThreadIds?.has(id),
      );
      if (toDismiss.length > 0) {
        for (const id of toDismiss) idleConsolidator.cancel(id); // the dismiss below distills it
        try {
          // Tracked so a shutdown (SIGTERM on app quit) waits for this distill (server.stop below).
          await trackPending(pendingDismisses, hook.dismiss(toDismiss));
        } catch (err) {
          console.error("[daemon] batch dismiss error on close (non-fatal, threads:", toDismiss, "):", err);
        } finally {
          for (const id of toDismiss) {
            (ws.data.dismissedThreadIds ??= new Set<string>()).add(id);
          }
        }
      }
    },
  };
}
