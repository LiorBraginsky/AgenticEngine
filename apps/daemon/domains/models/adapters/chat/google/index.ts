import type { ChatConnection } from "../../../chat.js";
import { createGoogleModelClient, GOOGLE_MODELS } from "../../google.js";

export const googleChat: ChatConnection = {
  id: "google",
  access: { kind: "key", secret: "GOOGLE_API_KEY", label: "Google" },
  create: ({ ref }, transport) => createGoogleModelClient({ ...transport, model: ref.model }),
  list: GOOGLE_MODELS,
  prices: {
    "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 },
    "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
    "gemini-helium": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
    "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
    "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
    "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  },
  // https://ai.google.dev/gemini-api/docs/pricing
  priceChanges: {
    "gemini-3.8-flash": { fromUtc: Date.UTC(2027, 0, 1), price: { input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 0 } },
    "gemini-4-hydrogen": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.875 } },
    "gemini-helium": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.875 } },
    "gemini-4-neon": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 3.75 } },
    "gemini-4-carbon": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  },
};
