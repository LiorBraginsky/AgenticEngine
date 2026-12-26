import type { ChatConnection } from "../../chat.js";
import { anthropicChat } from "./anthropic/index.js";
import { chatgptChat } from "./chatgpt/index.js";
import { googleChat } from "./google/index.js";
import { openaiChat } from "./openai/index.js";
import { openaiCompatChat } from "./openai-compat/index.js";

export const CHAT_CONNECTIONS: readonly ChatConnection[] = [anthropicChat, openaiChat, googleChat, openaiCompatChat, chatgptChat];

export function chatConnection(id: string): ChatConnection | undefined {
  return CHAT_CONNECTIONS.find((c) => c.id === id);
}
