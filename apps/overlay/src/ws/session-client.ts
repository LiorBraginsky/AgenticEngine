import type { AppPayload, Envelope, ColorPickerPrimitive, ColorSwatch } from "@agentic/protocol";
import { decideRender, decideTextRender, decideAppRender, buildToolResult, buildToolCancel } from "./tool-call-handler.js";

export { DAEMON_WS_URL as WS_URL } from "@agentic/contracts";

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;

export const DEFAULT_TURN_TIMEOUT_MS = 11 * 60_000;

type SessionStart = Extract<Envelope, { type: "session_start" }>;

export interface SessionResult {
  sessionId: string;
  reason: string;
}

export interface ToolCallContext {
  picker: ColorPickerPrimitive;
  sessionId: string;
  callId: string;
  sendResult: (picked: ColorSwatch) => void;
  sendCancel: () => void;
}

export interface RunSessionOptions {
  onToolCall?: (ctx: ToolCallContext) => void;
  onShowText?: (content: string) => void;
  onShowApp?: (app: AppPayload) => void;
  onSessionStart?: (clientSessionId: string) => void;
  handshakeTimeoutMs?: number;
  turnTimeoutMs?: number;
  onAck?: () => void;
  trigger?: SessionStart["trigger"];
}

export function buildSessionStart(text: string | undefined, trigger: SessionStart["trigger"] = "user"): {
  msg: SessionStart;
  clientSessionId: string;
} {
  const clientSessionId = crypto.randomUUID();
  const msg: SessionStart = {
    type: "session_start",
    ...(text === undefined ? { trigger: "external" as const } : { trigger, text }),
    client_session_id: clientSessionId,
  };
  return { msg, clientSessionId };
}

export interface SessionContext {
  clientSessionId: string;
  confirmedSessionId?: string;
  options: RunSessionOptions;
  settle: (result: SessionResult) => void;
  failTurn: (err: Error) => void;
  disarmTimeout: () => void;
  onAcked: () => void;
  send: (data: string) => void;
  settled: boolean;
}

export function routeInbound(env: Envelope, ctx: SessionContext): void {
  if (ctx.settled) return;

  if (env.type === "session_ack") {
    if (env.client_session_id === ctx.clientSessionId && ctx.confirmedSessionId === undefined) {
      ctx.confirmedSessionId = env.session_id;
      ctx.onAcked();
    }
    return;
  }
  if (env.type === "tool_call") {
    const decision = decideRender(env, ctx.confirmedSessionId);
    if (decision.kind === "render") {
      ctx.disarmTimeout();
      const { session_id, call_id, picker } = decision;
      ctx.options.onToolCall?.({
        picker, sessionId: session_id, callId: call_id,
        sendResult: (picked) => { if (!ctx.settled) ctx.send(JSON.stringify(buildToolResult(session_id, call_id, picked))); },
        sendCancel: () => { if (!ctx.settled) ctx.send(JSON.stringify(buildToolCancel(session_id, call_id))); },
      });
      return;
    }
    const textDecision = decideTextRender(env, ctx.confirmedSessionId);
    if (textDecision.kind === "render-text") {
      ctx.disarmTimeout();
      ctx.options.onShowText?.(textDecision.content);
      return;
    }
    const appDecision = decideAppRender(env, ctx.confirmedSessionId);
    if (appDecision.kind === "render-app") {
      ctx.disarmTimeout();
      ctx.options.onShowApp?.(appDecision.app);
    }
    return;
  }
  if (env.type === "session_end") {
    if (ctx.confirmedSessionId !== undefined && env.session_id === ctx.confirmedSessionId) {
      ctx.settle({ sessionId: env.session_id, reason: env.reason });
    }
    return;
  }
}
