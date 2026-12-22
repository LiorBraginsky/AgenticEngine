import { z } from "zod";

export const BRIDGE_WS_PATH = "/bridge";
export const MAX_BRIDGE_TEXT = 4_000;

export const BridgeSpeak = z.object({
  type: z.literal("speak"),
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(MAX_BRIDGE_TEXT),
});
export const BridgeClientMessage = z.discriminatedUnion("type", [BridgeSpeak]);
export type BridgeClientMessage = z.infer<typeof BridgeClientMessage>;

export const BridgeUtterance = z.object({
  type: z.literal("utterance"),
  utterance_id: z.string().min(1).max(100),
  text: z.string().min(1).max(MAX_BRIDGE_TEXT),
});
export const BridgeSpeakResult = z.object({
  type: z.literal("speak_result"),
  id: z.string().min(1).max(64),
  spoken: z.boolean(),
  reason: z.string().max(200).optional(),
});
export const BridgeServerMessage = z.discriminatedUnion("type", [BridgeUtterance, BridgeSpeakResult]);
export type BridgeServerMessage = z.infer<typeof BridgeServerMessage>;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function parseBridgeClientMessage(raw: string): BridgeClientMessage | undefined {
  const r = BridgeClientMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}

export function parseBridgeServerMessage(raw: string): BridgeServerMessage | undefined {
  const r = BridgeServerMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}
