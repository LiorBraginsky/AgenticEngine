import type { ChatConnection } from "../../../chat.js";
import { createOpenAIModelClient, OPENAI_MODELS } from "../../openai.js";

export const openaiChat: ChatConnection = {
  id: "openai",
  access: { kind: "key", secret: "OPENAI_API_KEY", label: "OpenAI" },
  create: ({ ref }, transport) => createOpenAIModelClient({ ...transport, model: ref.model }),
  list: OPENAI_MODELS,
  prices: {
    "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
    "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  },
};
