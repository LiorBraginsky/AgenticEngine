/**
 * Claude Code bridge wire: the engine-voice channel process ↔ daemon `/bridge` WebSocket
 * (spec claude-code-voice-bridge, phase 1).
 *
 * The channel is an MCP server that Claude Code spawns over stdio; it connects back to the daemon
 * as a WebSocket client with the per-install token as the subprotocol and NO Origin header (only a
 * local process that can read the 0600 token file can connect; any browser page sends an Origin
 * and is refused).
 *
 * Text frames only, JSON. Unknown or malformed frames are ignored by both sides (never a throw).
 */
import { z } from "zod";

export const BRIDGE_WS_PATH = "/bridge";
/** Longest text either side accepts in one frame. */
export const MAX_BRIDGE_TEXT = 4_000;

// ── channel → daemon ─────────────────────────────────────────────────────

/** Claude called the `speak` tool. The daemon answers with `speak_result` for the same id. */
export const BridgeSpeak = z.object({
  type: z.literal("speak"),
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(MAX_BRIDGE_TEXT),
});
export const BridgeClientMessage = z.discriminatedUnion("type", [BridgeSpeak]);
export type BridgeClientMessage = z.infer<typeof BridgeClientMessage>;

// ── daemon → channel ─────────────────────────────────────────────────────

/** What the user said in Claude Code mode (a finished spoken turn). */
export const BridgeUtterance = z.object({
  type: z.literal("utterance"),
  utterance_id: z.string().min(1).max(100),
  text: z.string().min(1).max(MAX_BRIDGE_TEXT),
});
/**
 * `spoken`: the text was queued on an active voice session. false + `reason`: nothing was said
 * (voice is off, or no voice session is open); the channel tells Claude so.
 */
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
