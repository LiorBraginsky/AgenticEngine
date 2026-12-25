import type { SessionMessage } from "../memory/index.js";
import type { ModelMessage } from "../models/index.js";

export function inTurns(conversation: readonly SessionMessage[]): ModelMessage[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const { role, content } of conversation) {
    const last = out.at(-1);
    if (role === "assistant" && last?.role === "assistant") last.content += `\n\n${content}`;
    else out.push({ role, content });
  }
  return out;
}
