import type { SessionMessage } from "../memory/index.js";
import type { ModelMessage } from "../models/index.js";

const ENGINE_SPOKE_FIRST = "(Engine spoke first.)";

export function inTurns(messages: readonly Pick<SessionMessage, "role" | "content">[]): ModelMessage[] {
  const turns: { role: "user" | "assistant"; content: string }[] = [];
  for (const { role, content } of messages) {
    const last = turns.at(-1);
    if (last?.role === role) last.content += `\n\n${content}`;
    else turns.push({ role, content });
  }
  return turns[0]?.role === "assistant" ? [{ role: "user", content: ENGINE_SPOKE_FIRST }, ...turns] : turns;
}

export function takeUnanswered(turns: ModelMessage[], asked: string): string {
  const last = turns.at(-1);
  if (last?.role !== "user") return asked;
  turns.pop();
  return `${last.content}\n\n${asked}`;
}
