import { expect, spyOn, test } from "bun:test";
import { complete } from "../complete.js";
import type { ModelClient, ModelRequest, ModelResult } from "../types.js";
import { createAnthropicModelClient } from "./anthropic.js";
import { createChatGPTModelClient } from "./chatgpt.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { createXaiModelClient } from "./xai.js";

type Body = Record<string, unknown>;
type Fetch = typeof globalThis.fetch;

const KEY = ["not", "a", "real", "key"].join("-");
const once = { apiKey: KEY, maxRetries: 0 };
const REQ: ModelRequest = {
  system: "S",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "look", description: "looks", inputSchema: { type: "object", properties: {} } }],
  maxTokens: 8192,
  thinking: "careful",
};

const events = (parts: Body[], named = false): Response =>
  new Response(parts.map((p) => `${named ? `event: ${String(p["type"])}\n` : ""}data: ${JSON.stringify(p)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

const claudeAnswer = (): Response =>
  events(
    [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "first " } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "look" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "sealed" } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "I look." } },
      { type: "content_block_stop", index: 2 },
      { type: "content_block_start", index: 5, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 5, delta: { type: "thinking_delta", thinking: "then" } },
      { type: "content_block_delta", index: 5, delta: { type: "signature_delta", signature: "sig-2" } },
      { type: "content_block_stop", index: 5 },
      { type: "content_block_start", index: 6, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 6, delta: { type: "text_delta", text: "Now." } },
      { type: "content_block_stop", index: 6 },
      { type: "content_block_start", index: 4, content_block: { type: "tool_use", id: "c1", name: "look", input: {} } },
      { type: "content_block_stop", index: 4 },
      { type: "content_block_start", index: 7, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 7, delta: { type: "signature_delta", signature: "sig-3" } },
      { type: "content_block_stop", index: 7 },
      { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 3 } },
      { type: "message_stop" },
    ],
    true,
  );

const chunk = (delta: Body, finish: string | null = null): Body => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] });
const openRouterAnswer = (): Response =>
  events([
    chunk({ reasoning: "first ", reasoning_details: [{ type: "reasoning.text", text: "first ", format: "f", index: 0 }] }),
    chunk({ reasoning: "look", reasoning_details: [{ type: "reasoning.text", text: "look", signature: null, index: 0 }] }),
    chunk({ reasoning_details: [{ type: "reasoning.text", signature: "sig-1", index: 0 }] }),
    chunk({ reasoning_details: [{ type: "reasoning.encrypted", data: "sealed", index: 1 }] }),
    chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "look", arguments: "{}" } }] }),
    chunk({}, "tool_calls"),
  ]);

const responsesAnswer = (): Response => {
  const reasoning = { type: "reasoning", id: "rs_1", summary: [], status: "completed", encrypted_content: "sealed" };
  const call = { type: "function_call", id: "fc_1", call_id: "c1", name: "look", arguments: "{}", status: "completed" };
  const response = { id: "r", object: "response", created_at: 1, model: "m" };
  return events(
    [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [], status: "in_progress" } },
      { type: "response.output_item.done", output_index: 0, item: reasoning },
      { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "", status: "in_progress" } },
      { type: "response.output_item.done", output_index: 1, item: call },
      { type: "response.completed", response: { ...response, status: "completed", output: [reasoning, call], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ].map((p, i) => ({ ...p, sequence_number: i })),
    true,
  );
};

const geminiAnswer = (): Response =>
  events([
    { candidates: [{ index: 0, content: { role: "model", parts: [{ text: "first look", thought: true }] } }] },
    { candidates: [{ index: 0, content: { role: "model", parts: [{ functionCall: { name: "look", args: {} }, thoughtSignature: "sig-1" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } },
  ]);

const LIST = (model: string): Body => ({ data: [{ id: model, reasoning: { supported_efforts: ["high", "medium", "low"], default_effort: "medium" } }] });

function wire(model: string, answer: () => Response, refuses: (body: Body) => boolean = () => false, why = "thoughts must not change") {
  const bodies: Body[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body === undefined || init.body === null) return Response.json(LIST(model));
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    return refuses(body) ? Response.json({ error: { message: why } }, { status: 400 }) : answer();
  }) as unknown as Fetch;
  return { bodies, fetch };
}

const claude = (fetch: Fetch, model = "claude-haiku-5-5"): ModelClient => createAnthropicModelClient({ ...once, model, fetch });
const openRouter = (fetch: Fetch, model = "maker/thinks"): ModelClient =>
  createOpenAICompatModelClient({ ...once, ref: { provider: "openai-compat", model, endpoint: "openrouter" }, endpoint: { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", loopback: false, profile: "generic" }, secret: null, tools: true, fetch });

function nextStep(answer: ModelResult, over: Partial<ModelRequest> = {}): ModelRequest {
  if (!answer.ok) throw new Error(answer.detail);
  return {
    ...REQ,
    messages: [
      ...REQ.messages,
      { role: "assistant", content: answer.text, toolCalls: answer.toolCalls, ...(answer.thoughts ? { thoughts: answer.thoughts } : {}) },
      { role: "tool", results: [{ callId: answer.toolCalls[0]!.id, name: "look", content: "seen" }] },
    ],
    ...over,
  };
}

const listIn = (body: Body): Body[] => (body["messages"] ?? body["input"] ?? body["contents"]) as Body[];
const SEALED = { type: "reasoning", id: "rs_1", encrypted_content: "sealed", summary: [] };

test.each([
  [
    "Claude",
    claude,
    claudeAnswer,
    (b: Body) => (listIn(b)[1]!["content"] as Body[]).map((part) => Object.fromEntries(Object.entries(part).filter(([name]) => name !== "cache_control"))),
    [
      { type: "thinking", thinking: "first look", signature: "sig-1" },
      { type: "redacted_thinking", data: "sealed" },
      { type: "text", text: "I look." },
      { type: "thinking", thinking: "then", signature: "sig-2" },
      { type: "text", text: "\n\nNow." },
      { type: "tool_use", id: "c1", name: "look", input: {} },
      { type: "thinking", thinking: "", signature: "sig-3" },
    ],
  ],
  [
    "OpenRouter",
    openRouter,
    openRouterAnswer,
    (b: Body) => listIn(b).find((m) => m["role"] === "assistant")!["reasoning_details"],
    [
      { type: "reasoning.text", text: "first look", signature: "sig-1", format: "f", index: 0 },
      { type: "reasoning.encrypted", data: "sealed", index: 1 },
    ],
  ],
  ["OpenAI", (fetch: Fetch) => createOpenAIModelClient({ ...once, model: "gpt-6.2-sol", fetch }), responsesAnswer, (b: Body) => listIn(b).filter((i) => i["type"] === "reasoning"), [SEALED]],
  ["ChatGPT", (fetch: Fetch) => createChatGPTModelClient({ model: "gpt-6.2-sol", fetch, accessToken: async () => ({ ok: true, token: KEY }) }), responsesAnswer, (b: Body) => listIn(b).filter((i) => i["type"] === "reasoning"), [SEALED]],
  ["Grok", (fetch: Fetch) => createXaiModelClient({ ...once, model: "grok-4.7", fetch }), responsesAnswer, (b: Body) => listIn(b).filter((i) => i["type"] === "reasoning"), [{ ...SEALED, status: "completed" }]],
  ["Gemini", (fetch: Fetch) => createGoogleModelClient({ ...once, model: "gemini-3.8-flash", fetch }), geminiAnswer, (b: Body) => (listIn(b)[1]!["parts"] as Body[]).map((p) => [p["text"] ?? "call", p["thought"] ?? false, p["thoughtSignature"]]), [["first look", true, undefined], ["call", false, "sig-1"]]],
] as [string, (fetch: Fetch) => ModelClient, () => Response, (body: Body) => unknown, unknown][])("%s gets its own thoughts back unchanged with the result of the tool", async (_name, make, answer, thoughtsIn, expected) => {
  const { bodies, fetch } = wire("maker/thinks", answer);
  const client = make(fetch);
  await complete(client, nextStep(await complete(client, REQ)));
  expect(bodies).toHaveLength(2);
  expect(thoughtsIn(bodies[1]!)).toEqual(expected);
});

test.each([
  ["Claude", claude, claudeAnswer],
  ["OpenRouter", openRouter, openRouterAnswer],
] as const)("%s: with Quick no thoughts are kept and none are sent", async (_name, make, answer) => {
  const { bodies, fetch } = wire("maker/thinks", answer);
  const client = make(fetch);
  const careful = await complete(client, REQ);
  const quick = await complete(client, nextStep(careful, { thinking: "quick" }));
  expect(quick).not.toHaveProperty("thoughts");
  expect(JSON.stringify(bodies[1])).not.toContain("sig-1");
});

test("a service that refuses the thoughts gets the same request without them: the level stays, those thoughts are not tried again, newer ones are", async () => {
  const model = "maker/refuses-thoughts";
  const { bodies, fetch } = wire(model, openRouterAnswer, (b) => JSON.stringify(b).includes("sig-1"));
  const client = openRouter(fetch, model);
  const step = nextStep(await complete(client, REQ));
  expect(await complete(client, step)).toMatchObject({ ok: true });
  expect(await complete(client, step)).toMatchObject({ ok: true });
  expect(bodies.map((b) => [b["reasoning_effort"], JSON.stringify(b).includes("sig-1")])).toEqual([["high", false], ["high", true], ["high", false], ["high", false]]);
  expect(await client.thinkingChoice?.()).toBe("levels");
  const newer = nextStep(await complete(client, REQ));
  await complete(client, newer);
  expect(JSON.stringify(bodies[5])).toContain("sig-1");
});

test("thoughts that leave no room are not sent again, and the level stays", async () => {
  const model = "maker/no-room";
  const { bodies, fetch } = wire(model, openRouterAnswer, (b) => JSON.stringify(b).includes("sig-1"), "This endpoint's maximum context length is 131072 tokens.");
  const client = openRouter(fetch, model);
  const step = nextStep(await complete(client, REQ));
  await complete(client, step);
  await complete(client, step);
  expect(bodies.map((b) => [b["reasoning_effort"], JSON.stringify(b).includes("sig-1")])).toEqual([["high", false], ["high", true], ["high", false], ["high", false]]);
});

test("a warning of the AI SDK never carries a thought into the log", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const { fetch } = wire("", responsesAnswer);
  const client = createOpenAIModelClient({ ...once, model: "gpt-6.2-sol", fetch });
  const replay = { openai: { itemId: "rs_1", reasoningEncryptedContent: "sealed" } };
  const step = nextStep(await complete(client, REQ));
  const at = { afterChars: 0, afterCalls: 0, replay };
  await complete(client, { ...step, messages: step.messages.map((m) => (m.role === "assistant" ? { ...m, thoughts: [{ text: "why", ...at }, { text: "", ...at }] } : m)) });
  const said = warn.mock.calls.map(String);
  warn.mockRestore();
  expect(said).toEqual(["[llm] AI SDK warning: other"]);
});
