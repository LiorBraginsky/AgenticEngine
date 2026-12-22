import { z } from "zod";
import { ToolCallPayload, ToolResultPayload } from "./tools.js";

export const Trigger = z.enum(["user", "cron", "external"]);
export type Trigger = z.infer<typeof Trigger>;

export const SessionEndReason = z
  .enum(["completed", "cancelled", "timeout", "error"])
  .or(z.string());
export type SessionEndReason = z.infer<typeof SessionEndReason>;

export const SessionStart = z.object({
  type: z.literal("session_start"),
  trigger: Trigger,
  text: z.string().optional(),
  client_session_id: z.string().optional(),
  thread_id: z.string().optional(),
});

export const SessionAck = z.object({
  type: z.literal("session_ack"),
  session_id: z.string(),
  client_session_id: z.string().optional(),
});

export const ToolCall = z.object({
  type: z.literal("tool_call"),
  session_id: z.string(),
  call_id: z.string(),
  payload: ToolCallPayload,
});

export const ToolResult = z.object({
  type: z.literal("tool_result"),
  session_id: z.string(),
  call_id: z.string(),
  payload: ToolResultPayload,
});

export const ToolCancel = z.object({
  type: z.literal("tool_cancel"),
  session_id: z.string(),
  call_id: z.string(),
});

export const SessionEnd = z.object({
  type: z.literal("session_end"),
  session_id: z.string(),
  reason: SessionEndReason,
});

export const Envelope = z.discriminatedUnion("type", [
  SessionStart,
  SessionAck,
  ToolCall,
  ToolResult,
  ToolCancel,
  SessionEnd,
]);
export type Envelope = z.infer<typeof Envelope>;

export const KNOWN_MESSAGE_TYPES = [
  "session_start",
  "session_ack",
  "tool_call",
  "tool_result",
  "tool_cancel",
  "session_end",
] as const;
export type KnownMessageType = (typeof KNOWN_MESSAGE_TYPES)[number];

export function parseEnvelope(
  raw: unknown,
):
  | { kind: "ok"; message: Envelope }
  | { kind: "unknown"; type?: string }
  | { kind: "invalid"; error: z.ZodError } {
  const result = Envelope.safeParse(raw);
  if (result.success) return { kind: "ok", message: result.data };

  const type =
    raw && typeof raw === "object" && "type" in raw
      ? (raw as { type?: unknown }).type
      : undefined;
  const typeStr = typeof type === "string" ? type : undefined;
  if (typeStr === undefined || !(KNOWN_MESSAGE_TYPES as readonly string[]).includes(typeStr)) {
    return { kind: "unknown", type: typeStr };
  }
  return { kind: "invalid", error: result.error };
}
