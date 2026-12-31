import type { ChatConnection } from "../../../chat.js";
import { createGoogleModelClient, GOOGLE_MODELS } from "../../google.js";

export const googleChat: ChatConnection = {
  id: "google",
  access: { kind: "key", secret: "GOOGLE_API_KEY", label: "Google" },
  rows: [
    {
      label: "Google (Gemini)",
      name: "Gemini",
      account: { company: "Google", place: "Google AI Studio", keysAt: "https://aistudio.google.com/api-keys" },
      keyHelp: "aistudio.google.com → Get API key",
      // Glyphs: Simple Icons (CC0), https://simpleicons.org; the marks belong to their owners.
      logo: "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81",
      suggestedModels: ["gemini-3.8-flash", "gemini-helium", "gemini-4-neon", "gemini-4-carbon"],
      modelNames: { "gemini-3.8-flash": "Gemini 3.8 Flash", "gemini-helium": "Gemini Helium", "gemini-4-neon": "Gemini Neon", "gemini-4-carbon": "Gemini Carbon" },
    },
  ],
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
