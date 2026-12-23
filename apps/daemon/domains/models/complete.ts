import type { ModelClient, ModelRequest, ModelResult, ModelStopReason, ModelToolCall, ModelUsage } from "./types.js";
import { UNKNOWN_USAGE } from "./types.js";

export async function complete(
  client: ModelClient,
  req: ModelRequest,
  signal?: AbortSignal,
  onText?: (delta: string) => void,
): Promise<ModelResult> {
  let text = "";
  const toolCalls: ModelToolCall[] = [];
  let stopReason: ModelStopReason = "other";
  let usage: ModelUsage = UNKNOWN_USAGE;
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
