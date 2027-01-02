import { parseEnvelope, type Envelope } from "@agentic/protocol";
import { type AgentProvider, buildOrdinalMap, type MemoryTurnSlice, type ProviderInput, type ProviderSessionState, SESSION_END_CLOSED_BY_REQUEST, withRememberedIndex } from "../domains/providers/index.js";
import { type ConsolidationHook, type IdleConsolidator, memDebug, type PageKeeper, type ThreadLifecycle } from "../domains/memory/index.js";
import type { BrainToolDetector } from "../domains/models/index.js";
import type { ReplyTap, ReplyTextEvent, VoiceHub } from "../domains/voice/index.js";
import type { ExternalAgents } from "./features.js";
import { goesOnByItself } from "@agentic/contracts";
import { background, type TurnTrace } from "@agentic/kernel";
import { trackPending } from "./lifecycle.js";

const sessions = new Map<string, ProviderSessionState>();
const sessionProviders = new Map<string, AgentProvider>();
export type SocketData = {
  sessionIds: Set<string>;
  activeThreadId?: string;
  dismissedThreadIds?: Set<string>;
  touchedThreadIds?: Set<string>;
  closed?: boolean;
  voice?: true;
  bridge?: true;
};

function endTurnWithError(ws: { send(data: string): number }, where: string, err: unknown, clientSessionId: string | undefined, sessionId: string | undefined): void {
  console.error(`[daemon] ${where} failed:`, err instanceof Error ? `${err.name}: ${err.message}` : "non-Error thrown");
  const session_id = sessionId ?? crypto.randomUUID();
  if (sessionId === undefined) send(ws, { type: "session_ack", session_id, client_session_id: clientSessionId });
  send(ws, { type: "session_end", session_id, reason: "error" });
}

function send(ws: { send(data: string): number }, out: Envelope): void {
  const check = parseEnvelope(out);
  if (check.kind !== "ok") {
    console.error("[daemon] refusing to send invalid outbound message", check);
    return;
  }
  ws.send(JSON.stringify(out));
}

const REDUCER_INPUT_TYPES = new Set(["session_start", "tool_result", "tool_cancel"]);

interface DaemonSocket {
  readonly data: SocketData;
  send(data: string): number;
  close(code?: number, reason?: string): void;
}

export interface SocketDeps {
  voiceHub: VoiceHub;
  external: ExternalAgents | undefined;
  lifecycle: ThreadLifecycle;
  idleConsolidator: IdleConsolidator;
  pageKeeper?: PageKeeper;
  hook: ConsolidationHook;
  pendingDismisses: Set<Promise<unknown>>;
  toolDetector: BrainToolDetector | undefined;
  replyTap: ReplyTap;
  trace: TurnTrace;
  providerModel: WeakMap<AgentProvider, string | null>;
  conversationTurn: () => () => void;
  conversationOver: () => void;
  activeProvider: () => AgentProvider;
  memoryActionsActive: () => boolean;
}

export function createSocketHandlers(deps: SocketDeps) {
  const { voiceHub, external, lifecycle, idleConsolidator, hook, pendingDismisses, toolDetector, replyTap, trace, providerModel } = deps;
  return {
    open(ws: DaemonSocket) {
      if (ws.data.voice) voiceHub.opened(ws);
      if (ws.data.bridge) external?.bridge.open(ws);
    },
    async message(ws: DaemonSocket, raw: string | Buffer) {
      if (ws.data.voice) return voiceHub.message(ws, raw);
      if (ws.data.bridge) return external?.bridge.message(ws, raw);
      let json: unknown;
      try {
        json = JSON.parse(typeof raw === "string" ? raw : raw.toString());
      } catch {
        console.error("[daemon] non-JSON frame ignored");
        return;
      }
      const parsed = parseEnvelope(json);
      if (parsed.kind !== "ok") {
        console.error("[daemon] inbound not in frozen contract:", parsed.kind);
        return;
      }
      const msg = parsed.message;
      if (!REDUCER_INPUT_TYPES.has(msg.type)) return;

      const inbound = msg as ProviderInput;
      const turnProvider =
        (inbound.type === "session_start" ? undefined : sessionProviders.get(inbound.session_id)) ?? deps.activeProvider();
      const turnMemoryActions = deps.memoryActionsActive();
      if (inbound.type === "session_start") toolDetector?.kick();

      let turnThreadId: string | undefined;
      let priorState: ProviderSessionState | undefined;
      let hydratedCount = 0;
      if (inbound.type === "session_start") {
        let begin: Awaited<ReturnType<ThreadLifecycle["beginTurn"]>>;
        const begun = deps.conversationTurn();
        try {
          begin = await lifecycle.beginTurn(inbound);
        } catch (err) {
          endTurnWithError(ws, "turn start", err, inbound.client_session_id, undefined);
          return;
        } finally {
          begun();
        }
        turnThreadId = begin.threadId;
        ws.data.activeThreadId = turnThreadId;
        idleConsolidator.cancel(turnThreadId);
        deps.pageKeeper?.personSpoke(turnThreadId);
        if (turnThreadId) (ws.data.touchedThreadIds ??= new Set<string>()).add(turnThreadId);

        let priorMessages = begin.priorMessages;
        let memoryActionSlice: MemoryTurnSlice | undefined;
        if (turnMemoryActions && begin.injectedFactIds.length > 0) {
          const n = begin.injectedFactIds.length;
          priorMessages = priorMessages.map((m, idx) =>
            idx < n ? { ...m, content: withRememberedIndex(m.content, idx + 1) } : m,
          );
          memoryActionSlice = { threadId: turnThreadId, ordinalMap: buildOrdinalMap(begin.injectedFactIds) };
        } else if (turnMemoryActions) {
          memoryActionSlice = { threadId: turnThreadId, ordinalMap: new Map() };
        }

        hydratedCount = priorMessages.length;
        priorState = (priorMessages.length || memoryActionSlice)
          ? {
              phase: "done",
              session_id: "",
              messages: priorMessages,
              rememberedCount: begin.injectedFactIds.length,
              ...(begin.page === undefined ? {} : { page: begin.page }),
              ...(begin.records === undefined ? {} : { records: begin.records }),
              lastingCount: begin.lastingCount ?? 0,
              ...(memoryActionSlice ? { memoryActionSlice } : {}),
            }
          : undefined;
      } else {
        priorState = sessions.get(inbound.session_id);
        turnThreadId = lifecycle.threadForSession(inbound.session_id);
      }

      memDebug("inject", {
        threadId: turnThreadId,
        turnType: inbound.type,
        userTextLen: inbound.type === "session_start" ? (inbound.text ?? "").length : 0,
        priorContext: (priorState?.messages ?? []).map((m) => ({
          role: m.role,
          len: m.content.length,
        })),
      });

      const tapId = inbound.type === "session_start" ? inbound.client_session_id : undefined;
      const turnStarted = Date.now();
      let ackedSid: string | undefined;
      let result: Awaited<ReturnType<AgentProvider["advance"]>>;
      const turnEnded = deps.conversationTurn();
      const goesOn = inbound.type === "session_start" && goesOnByItself(inbound) ? (inbound.client_session_id ?? crypto.randomUUID()) : undefined;
      if (goesOn !== undefined) voiceHub.goOn(goesOn);
      try {
        result = await turnProvider.advance(priorState, inbound, {
          emitEarly: (env) => {
            if (env.type === "session_ack") ackedSid = env.session_id;
            send(ws, env);
          },
          ...(tapId && voiceHub.enabled ? { onReplyText: (ev: ReplyTextEvent) => replyTap.publish(tapId, ev), onTools: (running: boolean) => replyTap.publish(tapId, { type: "tools", running }) } : {}),
          ...(turnThreadId !== undefined && inbound.type === "session_start" ? { threadId: turnThreadId } : {}),
          ...(tapId ? { clientSessionId: tapId, ...(voiceHub.enabled ? { turnKept: () => voiceHub.turnKept(tapId) } : {}), input: () => voiceHub.inputOf(tapId), spokenFrom: () => voiceHub.spokenFrom(tapId), language: () => voiceHub.languageOf(tapId), speechModels: () => voiceHub.speechModels() } : {}),
        });
      } catch (err) {
        if (goesOn !== undefined) voiceHub.wentOn(goesOn);
        endTurnWithError(ws, "provider", err, inbound.type === "session_start" ? inbound.client_session_id : undefined, ackedSid ?? (inbound.type === "session_start" ? undefined : inbound.session_id));
        return;
      } finally {
        turnEnded();
      }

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
        console.log(`[daemon] agent final text (${result.finalText.length} chars)`);
      }

      try {
        const sid = result.nextState.session_id;
        if (sid) {
          if (turnThreadId && inbound.type === "session_start") {
            const input = inbound.trigger !== "user" ? undefined : tapId !== undefined && voiceHub.spoken(tapId) ? "voice" : "text";
            lifecycle.bindSession(sid, turnThreadId, hydratedCount, input);
          }
          if (result.nextState.phase === "done") {
            const threadId = lifecycle.threadForSession(sid) ?? turnThreadId;
            if (threadId) {
              lifecycle.endTurn(threadId, sid, result.nextState.messages);
              if (!ws.data.closed) idleConsolidator.touch(threadId);
              if (deps.pageKeeper) background(deps.pageKeeper.replied(threadId), "memory");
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
      if (result.outbound.some((e) => e.type === "session_end" && e.reason === SESSION_END_CLOSED_BY_REQUEST)) deps.conversationOver();
      if (goesOn !== undefined) voiceHub.wentOn(goesOn, result.ok ? result.finalText : undefined);
    },
    async close(ws: DaemonSocket) {
      ws.data.closed = true;
      if (ws.data.voice) return voiceHub.close(ws);
      if (ws.data.bridge) return external?.bridge.close(ws);
      deps.conversationOver();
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

      const toDismiss = [...(ws.data.touchedThreadIds ?? [])].filter(
        (id) => !ws.data.dismissedThreadIds?.has(id),
      );
      if (toDismiss.length > 0) {
        for (const id of toDismiss) idleConsolidator.cancel(id);
        try {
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
