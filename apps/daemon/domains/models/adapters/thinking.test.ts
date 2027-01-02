import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import type { ThinkingLevel } from "@agentic/contracts";
import { complete } from "../complete.js";
import { withCostRecording } from "../cost.js";
import { ModelLedger } from "../ledger.js";
import { observeModelClient } from "../observe.js";
import type { ModelClient, ModelRequest } from "../types.js";
import { createAnthropicModelClient } from "./anthropic.js";
import { createChatGPTModelClient } from "./chatgpt.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { deeperEfforts, type Effort } from "./thinking.js";
import { createXaiModelClient } from "./xai.js";

const KEY = ["not", "a", "real", "key"].join("-");
const REQ: ModelRequest = { system: "S", messages: [{ role: "user", content: "hello" }], maxTokens: 8192 };

type Body = Record<string, unknown>;
type Reply = (body: Body) => Response | Promise<Response>;
type Make = (model: string, fetch: typeof globalThis.fetch) => ModelClient;

const refuse: Reply = () => Response.json({ error: { message: "no such effort" } }, { status: 400 });

function wire(reply: Reply = refuse, models: unknown = { data: [] }) {
  const bodies: Body[] = [];
  let listAsked = 0;
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.body === undefined || init.body === null) {
      listAsked++;
      return models instanceof Response ? models.clone() : Response.json(models);
    }
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    return reply(body);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, bodies, listAsked: () => listAsked };
}

const once = { apiKey: KEY, maxRetries: 0 };
const anthropic: Make = (model, fetch) => createAnthropicModelClient({ ...once, model, fetch });
const openai: Make = (model, fetch) => createOpenAIModelClient({ ...once, model, fetch });
const chatgpt: Make = (model, fetch) => createChatGPTModelClient({ model, fetch, accessToken: async () => ({ ok: true, token: KEY }) });
const google: Make = (model, fetch) => createGoogleModelClient({ ...once, model, fetch });
const xai: Make = (model, fetch) => createXaiModelClient({ ...once, model, fetch });
const server =
  (name: string, baseUrl: string, profile: "generic" | "ollama" = "generic"): Make =>
  (model, fetch) =>
    createOpenAICompatModelClient({ ...once, ref: { provider: "openai-compat", model, endpoint: name }, endpoint: { name, baseUrl, loopback: profile === "ollama", profile }, secret: null, tools: true, fetch });
const openrouter = server("openrouter", "https://openrouter.ai/api/v1");

async function sent(make: Make, model: string, level: ThinkingLevel | undefined, models?: unknown): Promise<Body> {
  const { fetch, bodies } = wire(refuse, models);
  await complete(make(model, fetch), { ...REQ, ...(level ? { thinking: level } : {}) });
  return bodies[0]!;
}

const effortIn = (body: Body): unknown =>
  (body["output_config"] as Body | undefined)?.["effort"] ??
  (body["reasoning"] as Body | undefined)?.["effort"] ??
  body["reasoning_effort"] ??
  ((body["generationConfig"] as Body | undefined)?.["thinkingConfig"] as Body | undefined)?.["thinkingLevel"];

const thinks = (reasoning: unknown) => (id: string) => ({ data: [{ id: "broken", reasoning: 7 }, { id, reasoning }] });
const all = ["max", "xhigh", "high", "medium", "low"];

describe("what each service is asked for", () => {
  test.each([
    ["Claude that can go without thinking", anthropic, "claude-haiku-5-5", undefined, "medium", "high"],
    ["Claude that always thinks", anthropic, "claude-opus-5-6", "low", "medium", "high"],
    ["Claude that runs at high effort when no effort is named", anthropic, "claude-sonnet-5-5", undefined, "high", "xhigh"],
    ["OpenAI", openai, "gpt-6.2-sol", "low", "medium", "high"],
    ["an OpenAI model nobody has described", openai, "gpt-99", "low", "medium", "high"],
    ["ChatGPT", chatgpt, "gpt-6.2-sol", "low", "medium", "high"],
    ["Gemini", google, "gemini-3.8-flash", "low", "medium", "high"],
    ["Grok", xai, "grok-4.7", "low", "medium", "high"],
  ] as const)("%s: %p %s", async (_name, make, model, quick, balanced, careful) => {
    expect(effortIn(await sent(make, model, "quick"))).toBe(quick);
    expect(effortIn(await sent(make, model, "balanced"))).toBe(balanced);
    expect(effortIn(await sent(make, model, "careful"))).toBe(careful);
  });

  test.each([
    ["the usual scale", thinks({ supported_efforts: all, default_effort: "medium" }), "medium", "high"],
    ["a model that already thinks hard by itself is not asked for less", thinks({ supported_efforts: all, default_effort: "high" }), "high", "xhigh"],
    ["no medium: the nearest lower level", thinks({ supported_efforts: ["high", "low"], default_effort: "low" }), "low", "high"],
    ["thinking is off until asked for", thinks({ supported_efforts: [...all, "none"], default_effort: "medium", default_enabled: false }), "medium", "high"],
  ] as const)("OpenRouter, %s", async (name, models, balanced, careful) => {
    const model = `maker/${name.length}`;
    expect(effortIn(await sent(openrouter, model, "quick", models(model)))).toBeUndefined();
    expect(effortIn(await sent(openrouter, `${model}:nitro`, "balanced", models(model)))).toBe(balanced);
    expect(effortIn(await sent(openrouter, model, "careful", models(model)))).toBe(careful);
  });

  test("a Grok we did not pick is asked only for what its list offers", async () => {
    const models = (id: string, efforts: string[]) => ({ data: [{ id, capabilities: { reasoning_effort: efforts } }] });
    expect(effortIn(await sent(xai, "grok-a", "careful", models("grok-a", ["low", "medium"])))).toBe("medium");
    expect(effortIn(await sent(xai, "grok-b", "careful", models("grok-b", ["high"])))).toBeUndefined();
  });

  test("Claude thinks only when it is told to, and nothing else of the request changes", async () => {
    const quick = await sent(anthropic, "claude-haiku-5-5", "quick");
    const careful = await sent(anthropic, "claude-haiku-5-5", "careful");
    expect(quick["thinking"]).toEqual({ type: "disabled" });
    expect(careful["thinking"]).toMatchObject({ type: "adaptive" });
    expect({ ...careful, thinking: null, output_config: null, max_tokens: 0 }).toEqual({ ...quick, thinking: null, output_config: null, max_tokens: 0 });
  });
});

describe("a request without a level, or with Quick", () => {
  test.each([
    [anthropic, "claude-sonnet-5-5"],
    [anthropic, "claude-opus-5-6"],
    [openai, "gpt-6.2-sol"],
    [chatgpt, "gpt-6.2-sol"],
    [google, "gemini-3.8-flash"],
    [xai, "grok-4.7"],
    [openrouter, "maker/any"],
    [server("ollama", "http://127.0.0.1:11434/v1", "ollama"), "qwen3:8b"],
  ] as const)("is the same request: %p %s", async (make, model) => {
    expect(JSON.stringify(await sent(make, model, "quick"))).toBe(JSON.stringify(await sent(make, model, undefined)));
  });

  test("does not ask OpenRouter for its list", async () => {
    const { fetch, listAsked } = wire();
    await complete(openrouter("maker/unasked", fetch), { ...REQ, thinking: "quick" });
    expect(listAsked()).toBe(0);
  });
});

describe("a model with no choice", () => {
  test.each([
    ["an older Claude with a thinking budget", anthropic, "claude-haiku-4-5", undefined],
    ["an OpenAI model that does not think", openai, "gpt-4.1", undefined],
    ["an OpenAI model with one step", openai, "gpt-5-pro", undefined],
    ["a dated OpenAI model that does not think", openai, "gpt-4o-2024-08-06", undefined],
    ["a model in Ollama", server("ollama", "http://127.0.0.1:11434/v1", "ollama"), "qwen3:8b", undefined],
    ["a model on someone's own server", server("deepseek", "https://api.deepseek.example/v1"), "deepseek-v4", undefined],
    ["a model that OpenRouter lists without levels", openrouter, "maker/plain", thinks(null)("maker/plain")],
    ["a model that has only the level it already uses", openrouter, "maker/one", thinks({ supported_efforts: ["max", "high"], default_effort: "max" })("maker/one")],
  ] as const)("%s says so and gets today's request", async (_name, make, model, models) => {
    const { fetch } = wire(refuse, models);
    expect((await make(model, fetch).thinkingChoice?.()) ?? "always_same").toBe("always_same");
    expect(await sent(make, model, "careful", models)).toEqual(await sent(make, model, undefined, models));
  });

  test("is not assumed when the list could not be read", async () => {
    const { fetch } = wire(refuse, new Response("<html>", { status: 503 }));
    expect(await openrouter("maker/unread", fetch).thinkingChoice?.()).toBe("unknown");
  });
});

test("the choice is still known behind the wrappers that count money and watch a call", async () => {
  const client = anthropic("claude-opus-5-6", wire().fetch);
  for (const wrapped of [client, withCostRecording(client, "brain", () => {}), observeModelClient(client, {}), new ModelLedger(new Database(":memory:")).record(client, { activity: "task" })]) {
    expect(await wrapped.thinkingChoice?.()).toBe("levels");
  }
});

describe("when the service refuses the level", () => {
  const answer = (): Response =>
    new Response(
      [{ choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]
        .map((c) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", ...c })}\n\n`)
        .join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  const levels = (model: string): unknown => thinks({ supported_efforts: all, default_effort: "medium" })(model);

  test("the task goes on without it, and the model is not asked again", async () => {
    const model = "maker/refuses";
    const { fetch, bodies } = wire((body) => ("reasoning_effort" in body ? refuse(body) : answer()), levels(model));
    expect(await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: true, text: "hi" });
    expect(await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: true, text: "hi" });
    expect(bodies.map(effortIn)).toStrictEqual(["high", undefined, undefined]);
    expect(await openrouter(model, fetch).thinkingChoice?.()).toBe("always_same");
  });

  test("a request refused for another reason fails once, and the level is tried again next time", async () => {
    const model = "maker/other-reason";
    const { fetch, bodies } = wire(refuse, levels(model));
    expect(await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: false, kind: "bad_request" });
    await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" });
    expect(bodies.map(effortIn)).toStrictEqual(["high", undefined, "high", undefined]);
  });

  test("no room for the thinking is not a refusal: the same request goes without it, and the level stays", async () => {
    const model = "maker/small-context";
    const full: Reply = () => Response.json({ error: { message: "This endpoint's maximum context length is 131072 tokens." } }, { status: 400 });
    const { fetch, bodies } = wire((body) => ((body["max_tokens"] as number) > 8192 ? full(body) : answer()), levels(model));
    expect(await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: true, text: "hi" });
    expect(bodies.map(effortIn)).toStrictEqual(["high", undefined]);
    expect(await openrouter(model, fetch).thinkingChoice?.()).toBe("levels");
  });

  test("a model is never asked for more output than its list allows", async () => {
    const model = "maker/small-output";
    const list = { data: [{ id: model, reasoning: { supported_efforts: all }, top_provider: { max_completion_tokens: 20_000 } }] };
    expect((await sent(openrouter, model, "careful", list))["max_tokens"]).toBe(20_000);
    expect((await sent(openrouter, model, "quick", list))["max_tokens"]).toBe(8192);
  });

  const broken = (...parts: [string, Body][]): Reply => () =>
    new Response(parts.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  const start: [string, Body] = ["response.created", { response: { id: "r", object: "response", created_at: 1, model: "m", status: "in_progress", output: [] } }];
  const wrong: [string, Body] = ["error", { code: "x", message: "Content violates usage guidelines.", sequence_number: 9 }];

  test.each([
    ["thinking", ["response.reasoning_summary_part.added", { item_id: "i", output_index: 0, summary_index: 0, part: { type: "summary_text", text: "" } }]],
    ["words", ["response.output_text.delta", { item_id: "i", output_index: 0, content_index: 0, delta: "hi" }]],
  ] as [string, [string, Body]][])("work that broke off after %s is not done twice", async (_what, part) => {
    const { fetch, bodies } = wire(broken(start, part, wrong));
    expect(await complete(xai("grok-4.7", fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: false, kind: "bad_request" });
    expect(bodies).toHaveLength(1);
  });

  test("a web search is asked for without a level", async () => {
    const { fetch, bodies } = wire();
    await complete(openai("gpt-6.2-sol", fetch), { ...REQ, thinking: "careful", webSearch: true });
    expect(bodies.map(effortIn)).toEqual(["low"]);
  });

  test.each([
    [401, "auth"],
    [429, "rate_limit"],
    [500, "unavailable"],
  ] as const)("HTTP %p is not about the level and is not repeated", async (status, kind) => {
    const model = `maker/${status}`;
    const { fetch, bodies } = wire(() => Response.json({ error: { message: "no" } }, { status }), levels(model));
    expect(await complete(openrouter(model, fetch), { ...REQ, thinking: "careful" })).toMatchObject({ ok: false, kind });
    expect(bodies).toHaveLength(1);
  });
});

describe("room and patience", () => {
  test("a deeper level leaves room for thinking beside the answer", async () => {
    const room = async (level: ThinkingLevel): Promise<number> => (await sent(anthropic, "claude-haiku-5-5", level))["max_tokens"] as number;
    expect(await room("quick")).toBe(8192);
    expect(await room("balanced")).toBeGreaterThan(8192);
    expect(await room("careful")).toBeGreaterThan(await room("balanced"));
  });

  test.each([
    ["quick", "10ms"],
    ["balanced", "30ms"],
    ["careful", "50ms"],
  ] as const)("%s: silence counts as a fault after %s", async (level, waited) => {
    const silent = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof globalThis.fetch;
    const client = createOpenAIModelClient({ ...once, model: "gpt-6.2-sol", fetch: silent, stall: { firstByteMs: 10 } });
    expect(await complete(client, { ...REQ, thinking: level })).toMatchObject({ ok: false, kind: "unavailable", detail: `provider sent no response in ${waited}` });
  });

  const never = ((_url: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof globalThis.fetch;
  const opensAndStalls = (async () =>
    new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(": open\n\n")) }), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof globalThis.fetch;

  test.each([
    ["OpenAI", (o: object) => createOpenAIModelClient({ ...once, model: "gpt-6.2-sol", ...o })],
    ["Claude", (o: object) => createAnthropicModelClient({ ...once, model: "claude-opus-5-6", ...o })],
    ["Gemini", (o: object) => createGoogleModelClient({ ...once, model: "gemini-3.8-flash", ...o })],
    ["Grok", (o: object) => createXaiModelClient({ ...once, model: "grok-4.7", ...o })],
    ["ChatGPT", (o: object) => createChatGPTModelClient({ model: "gpt-6.2-sol", accessToken: async () => ({ ok: true, token: KEY }), ...o })],
  ] as const)("%s: one client is patient only with the request that thinks deeper", async (_name, make) => {
    const client = make({ fetch: never, stall: { firstByteMs: 10 } });
    const said = async (level: ThinkingLevel): Promise<unknown> => ((await complete(client, { ...REQ, thinking: level })) as { detail?: string }).detail;
    expect([await said("quick"), await said("careful"), await said("quick")]).toEqual(["10ms", "50ms", "10ms"].map((ms) => `provider sent no response in ${ms}`));
  });

  test("silence in the middle of an answer and the longest answer are measured with the same patience", async () => {
    const stalled = createOpenAIModelClient({ ...once, model: "gpt-6.2-sol", fetch: opensAndStalls, stall: { idleMs: 10 } });
    expect(await complete(stalled, { ...REQ, thinking: "careful" })).toMatchObject({ detail: "provider stopped responding for 50ms" });
    const limits: number[] = [];
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => (limits.push(ms), new AbortController().signal));
    await complete(openai("gpt-6.2-sol", wire().fetch), { ...REQ, thinking: "careful" });
    timeout.mockRestore();
    expect(limits).toEqual([3_000_000, 600_000]);
  });
});

test.each([
  [["low", "medium", "high"], "low", { balanced: "medium", careful: "high" }],
  [["high", "minimal", "none"], "minimal", { balanced: "minimal", careful: "high" }],
  [["max", "high", "low"], "high", "always_same"],
  [["max"], "max", "always_same"],
  [["max", "low"], "low", "always_same"],
  [["none"], "none", "always_same"],
  [[], "medium", "always_same"],
] as [string[], Effort, unknown][])("offered %p, today %s: %p", (offered, today, levels) => {
  expect(deeperEfforts(offered, today)).toEqual(levels as never);
});

test("several models asked about at the same time share one download of the service's list", async () => {
  const ids = ["maker/shared-1", "maker/shared-2", "maker/shared-3"];
  const { fetch, listAsked } = wire(refuse, { data: [{ id: ids[0], reasoning: { supported_efforts: all } }, { id: ids[1], reasoning: null }] });
  expect(await Promise.all(ids.map((id) => openrouter(id, fetch).thinkingChoice?.()))).toEqual(["levels", "always_same", "unknown"]);
  expect(listAsked()).toBe(1);
});
