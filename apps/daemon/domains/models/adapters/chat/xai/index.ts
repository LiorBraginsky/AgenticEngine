import type { ChatConnection } from "../../../chat.js";
import { createXaiModelClient, XAI_MODELS, XAI_SECRET } from "../../xai.js";

export const xaiChat: ChatConnection = {
  id: "xai",
  access: { kind: "key", secret: XAI_SECRET, label: "Grok" },
  rows: [
    {
      label: "xAI (Grok)",
      name: "Grok",
      account: { company: "xAI", place: "xAI Console", keysAt: "https://console.x.ai/team/default/api-keys", creditAt: "https://console.x.ai/team/default/billing" },
      keyHelp: "console.x.ai → API Keys",
      // Glyph: Lobe Icons (MIT), https://github.com/lobehub/lobe-icons; the mark belongs to its owner.
      logo: "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815",
      suggestedModels: ["grok-4.7", "grok-4.3"],
      modelNames: { "grok-4.7": "Grok 4.7", "grok-4.3": "Grok 4.3" },
      // https://docs.grok.com/developers/faq/security
      dataCondition: { company: "xAI", setting: "Zero Data Retention", keptDays: 30, changeIn: "xAI Console", changeAt: "https://console.x.ai/team/default/settings/team" },
    },
  ],
  create: ({ ref }, transport) => createXaiModelClient({ ...transport, model: ref.model }),
  list: XAI_MODELS,
  // https://docs.grok.com/developers/pricing
  prices: {
    "grok-4.7": { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
    "grok-4.3": { input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 0 },
  },
};
