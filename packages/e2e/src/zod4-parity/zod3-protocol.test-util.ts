/**
 * Test-only copy of the @agentic/protocol schemas as they were on zod 3, before the move to zod 4
 * (packages/protocol/src/{primitives,tools,envelope}.ts at 1f0fefb, doc comments dropped). It is the
 * parity oracle for zod4-parity.test.ts: never edit it to make that test pass.
 */
import { z } from "zod";

export const ColorSwatch = z.object({
  label: z.string(),
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type ColorSwatch = z.infer<typeof ColorSwatch>;

export const ColorPickerPrimitive = z.object({
  primitive: z.literal("color-picker"),
  question: z.string(),
  palette: z.array(ColorSwatch).min(1),
});
export type ColorPickerPrimitive = z.infer<typeof ColorPickerPrimitive>;

export const TextPrimitive = z.object({
  primitive: z.literal("text"),
  content: z.string(),
});
export type TextPrimitive = z.infer<typeof TextPrimitive>;

export const ShowColorPickerArgs = z.object({
  picker: ColorPickerPrimitive,
});
export type ShowColorPickerArgs = z.infer<typeof ShowColorPickerArgs>;

export const ShowColorPickerResult = z.object({
  picked: ColorSwatch,
});
export type ShowColorPickerResult = z.infer<typeof ShowColorPickerResult>;

export const ShowTextArgs = z.object({
  text: TextPrimitive,
});
export type ShowTextArgs = z.infer<typeof ShowTextArgs>;

export const APP_HTML_MAX_CHARS = 512 * 1024;
export const HTTPS_ORIGIN_RE = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;
export const HttpsOrigin = z.string().regex(HTTPS_ORIGIN_RE);
export const CONNECTOR_ID_RE = /^[a-z0-9-]{1,24}$/;
export const AppPayload = z.object({
  connector_id: z.string().regex(CONNECTOR_ID_RE),
  tool_name: z.string().min(1).max(128),
  title: z.string().max(200),
  html: z.string().min(1).max(APP_HTML_MAX_CHARS),
  csp: z.object({
    connect_domains: z.array(HttpsOrigin).max(32),
    resource_domains: z.array(HttpsOrigin).max(32),
  }),
  tool_input: z.record(z.unknown()),
  tool_result: z.unknown(),
});
export type AppPayload = z.infer<typeof AppPayload>;

export const ShowAppArgs = z.object({
  app: AppPayload,
});
export type ShowAppArgs = z.infer<typeof ShowAppArgs>;

export const ToolCallPayload = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("show_color_picker"), args: ShowColorPickerArgs }),
  z.object({ tool: z.literal("show_text"), args: ShowTextArgs }),
  z.object({ tool: z.literal("show_app"), args: ShowAppArgs }),
]);
export type ToolCallPayload = z.infer<typeof ToolCallPayload>;

export const ToolResultPayload = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("show_color_picker"), result: ShowColorPickerResult }),
]);
export type ToolResultPayload = z.infer<typeof ToolResultPayload>;

export const KNOWN_TOOLS = ["show_color_picker", "show_text", "show_app"] as const;
export type KnownToolName = (typeof KNOWN_TOOLS)[number];

export function classifyTool(
  tool: unknown,
): { known: true; name: KnownToolName } | { known: false } {
  if (typeof tool === "string" && (KNOWN_TOOLS as readonly string[]).includes(tool)) {
    return { known: true, name: tool as KnownToolName };
  }
  return { known: false };
}

export const TOOL_INTERACTION = {
  show_color_picker: "interactive",
  show_text: "display-only",
  show_app: "display-only",
} as const satisfies Record<KnownToolName, "interactive" | "display-only">;

export type ToolInteraction = (typeof TOOL_INTERACTION)[KnownToolName];

export function toolInteraction(tool: string): ToolInteraction | undefined {
  return (TOOL_INTERACTION as Record<string, ToolInteraction>)[tool];
}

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
