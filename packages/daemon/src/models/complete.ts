/**
 * complete() — collect a ModelClient stream into one whole reply (Phase 2 spec S1).
 * Used where the caller needs the full answer at once (today's brain loop, distiller).
 */
import type { ModelClient, ModelRequest, ModelResult, ModelStopReason, ModelToolCall, ModelUsage } from "./types.js";
import { ZERO_USAGE } from "./types.js";

export async function complete(
  client: ModelClient,
  req: ModelRequest,
  signal?: AbortSignal,
  /** Each text delta as it arrives (voice speaks the reply while it streams). */
  onText?: (delta: string) => void,
): Promise<ModelResult> {
  let text = "";
  const toolCalls: ModelToolCall[] = [];
  let stopReason: ModelStopReason = "other";
  let usage: ModelUsage = ZERO_USAGE;
  for await (const ev of client.stream(req, signal)) {
    switch (ev.type) {
      case "text":
        text += ev.delta;
        onText?.(ev.delta);
        break;
      case "tool_call":
        toolCalls.push(ev.call);
        break;
      case "done":
        stopReason = ev.stopReason;
        usage = ev.usage;
        break;
      case "error":
        return { ok: false, kind: ev.kind, detail: ev.detail };
    }
  }
  return { ok: true, text, toolCalls, stopReason, usage };
}
