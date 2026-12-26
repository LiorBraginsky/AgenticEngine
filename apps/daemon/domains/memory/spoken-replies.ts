import { readConversationPage } from "./conversation-feed.js";
import type { MemoryStore } from "./store.js";

const LAST_MESSAGES = 50;

export function lastRepliesToSpeech(store: MemoryStore, max: number): string[] {
  const { messages } = readConversationPage(store, LAST_MESSAGES);
  return messages.filter((m, i) => m.role === "assistant" && messages[i + 1]?.role === "user" && messages[i + 1]?.input === "voice").map((m) => m.content).slice(0, max);
}
