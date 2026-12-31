import { expect, test } from "bun:test";
import { fakeOpenAIFetch } from "../../../../../test-setup/model-fakes/fake-openai-fetch.js";
import { fakeXaiFetch } from "../../../../../test-setup/model-fakes/fake-xai-fetch.js";
import { complete } from "../complete.js";
import { withCostRecording, type CostRecord } from "../cost.js";
import type { ModelClient, ModelRequest } from "../types.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { createXaiModelClient } from "./xai.js";

const REQ: ModelRequest = { system: "s", messages: [{ role: "user", content: "hello" }], maxTokens: 16 };
const UNKNOWN = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
const KEY = "test-key";

const sse = (...frames: unknown[]): string => frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("");
const chunk = (delta: unknown, finish: string | null): unknown => ({
  id: "c",
  object: "chat.completion.chunk",
  created: 1,
  model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const answering = (rawSse: string): typeof globalThis.fetch => fakeOpenAIFetch([{ rawSse }]).fetch;

const CLIENTS: Record<string, () => ModelClient> = {
  "openai-compat": () =>
    createOpenAICompatModelClient({
      ref: { provider: "openai-compat", model: "m", endpoint: "remote" },
      endpoint: { name: "remote", baseUrl: "https://api.remote.example/v1", loopback: false, profile: "generic" },
      secret: null,
      tools: true,
      maxRetries: 0,
      fetch: answering(sse(chunk({ role: "assistant", content: "hi" }, null), chunk({}, "stop")) + "data: [DONE]\n\n"),
    }),
  google: () =>
    createGoogleModelClient({
      model: "gemini-3.8-flash",
      apiKey: KEY,
      maxRetries: 0,
      fetch: answering(sse({ candidates: [{ content: { role: "model", parts: [{ text: "hi" }] }, index: 0, finishReason: "STOP" }] })),
    }),
  openai: () =>
    createOpenAIModelClient({
      model: "gpt-6.2-sol",
      apiKey: KEY,
      maxRetries: 0,
      fetch: answering(
        sse(
          { type: "response.created", response: { id: "r", object: "response", created_at: 1, model: "m", status: "in_progress" } },
          { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "i", role: "assistant", status: "in_progress", content: [] } },
          { type: "response.output_text.delta", item_id: "i", output_index: 0, content_index: 0, delta: "hi" },
        ),
      ),
    }),
  xai: () => createXaiModelClient({ model: "grok-4.7", apiKey: KEY, maxRetries: 0, fetch: fakeXaiFetch([{ text: "hi", usage: "none" }]).fetch }),
};

test.each(Object.keys(CLIENTS))("%s: a stream without usage has unknown tokens and an unknown price, not 0", async (name) => {
  const records: CostRecord[] = [];
  const res = await complete(withCostRecording(CLIENTS[name]!(), "brain", (r) => records.push(r)), REQ);
  expect(res).toMatchObject({ ok: true, text: "hi", usage: UNKNOWN });
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ ...UNKNOWN, estUsd: null });
});
