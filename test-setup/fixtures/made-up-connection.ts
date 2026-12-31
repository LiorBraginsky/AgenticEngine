import { CHAT_CONNECTIONS, type ChatConnection } from "../../apps/daemon/domains/models/index.js";
import { resolveSecret, type ApiKeyName } from "../../apps/daemon/domains/secrets/index.js";
import { hostEnv } from "../../packages/kernel/src/index.js";

const server = hostEnv().MADE_UP_SERVER ?? "";
const secret: ApiKeyName = "MODEL_MADE_UP_API_KEY";
const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });

const madeUp: ChatConnection = {
  id: "made-up",
  access: { kind: "key", secret, label: "Made Up" },
  rows: [{ label: "Made Up (API key)", suggestedModels: ["mu-1"], modelNames: { "mu-1": "Mu One" } }],
  create: ({ ref }) => ({
    ref,
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream() {
      const found = resolveSecret(secret);
      const reply = await fetch(`${server}/chat`, { method: "POST", headers: bearer(found.ok ? found.key : ""), body: ref.model });
      yield { type: "text", delta: await reply.text() };
      yield { type: "done", stopReason: "end", usage: { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  }),
  list: { url: `${server}/models`, headers: bearer, refusal: () => undefined, read: (body) => (body as string[]).map((id) => ({ id, name: id })) },
  prices: { "mu-1": { input: 3, output: 6, cacheRead: 0, cacheWrite: 0 } },
};

(CHAT_CONNECTIONS as ChatConnection[]).push(madeUp);
