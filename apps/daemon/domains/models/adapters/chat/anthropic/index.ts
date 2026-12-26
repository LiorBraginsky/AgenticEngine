import type { ChatConnection } from "../../../chat.js";
import { ANTHROPIC_MODELS, createAnthropicModelClient } from "../../anthropic.js";

export const anthropicChat: ChatConnection = {
  id: "anthropic",
  access: { kind: "key", secret: "ANTHROPIC_API_KEY", label: "Anthropic" },
  create: ({ ref }, transport) => createAnthropicModelClient({ ...transport, model: ref.model }),
  list: ANTHROPIC_MODELS,
  prices: {
    "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  },
};
