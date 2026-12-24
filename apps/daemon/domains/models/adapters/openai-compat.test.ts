import { test, expect, describe, spyOn, beforeEach } from "bun:test";
import { createOpenAICompatModelClient, stallLimitsFor, type OpenAICompatClientOptions } from "./openai-compat.js";
import { LOCAL_STALL } from "./stall-watch.js";
import { complete } from "../complete.js";
import { withCostRecording, type CostRecord } from "../cost.js";
import { fakeOpenAIFetch, type FakeOpenAIReply } from "../../../../../test-setup/model-fakes/fake-openai-fetch.js";
import { _resetMemo } from "../../secrets/index.js";
import type { ModelRequest } from "../types.js";
import type { EndpointConfig } from "../config.js";

const OLLAMA: EndpointConfig = { name: "ollama", baseUrl: "http://127.0.0.1:11434/v1", loopback: true, profile: "ollama" };
const DEEPSEEK: EndpointConfig = { name: "deepseek", baseUrl: "https://api.deepseek.example/v1", loopback: false, profile: "generic" };

const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 512,
};

function client(replies: FakeOpenAIReply[], over: Partial<OpenAICompatClientOptions> = {}) {
  const fake = fakeOpenAIFetch(replies);
  const endpoint = over.endpoint ?? OLLAMA;
  const c = createOpenAICompatModelClient({
    ref: { provider: "openai-compat", model: "qwen3:8b", endpoint: endpoint.name, ...(endpoint.loopback ? { local: true } : {}) },
    endpoint,
    secret: null,
    tools: true,
    fetch: fake.fetch,
    maxRetries: 0,
    ...over,
  });
  return { c, requests: fake.requests };
}

beforeEach(() => _resetMemo());

describe("request on the wire", () => {
  test("chat completions URL, model, max_tokens, system message, tools as functions, usage requested", async () => {
    const { c, requests } = client([{ text: "hi" }]);
    await complete(c, REQ);
    const r = requests[0]!;
    expect(r.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(r.body["model"]).toBe("qwen3:8b");
    expect(r.body["max_tokens"]).toBe(512);
    expect(r.body["stream"]).toBe(true);
    expect(r.body["stream_options"]).toEqual({ include_usage: true });
    const messages = r.body["messages"] as Array<{ role: string; content: unknown }>;
    expect(messages[0]).toEqual({ role: "system", content: "SYSTEM PROMPT" });
    const tools = r.body["tools"] as Array<{ type: string; function: { name: string } }>;
    expect(tools.map((t) => t.function.name)).toEqual(["memory_search"]);
  });

  test("generic profile: forced final keeps tools declared and sends tool_choice none", async () => {
    const { c, requests } = client([{ text: "final" }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    await complete(c, {
      ...REQ,
      toolChoice: "none",
      messages: [
        { role: "user", content: "find tea" },
        { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "memory_search", input: { query: "tea" } }] },
        { role: "tool", results: [{ callId: "call_1", name: "memory_search", content: "oolong" }] },
      ],
    });
    expect((requests[0]!.body["tools"] as unknown[]).length).toBe(1);
    expect(requests[0]!.body["tool_choice"]).toBe("none");
  });

  test("ollama profile: forced final answer leaves tools and tool_choice out (Ollama ignores tool_choice)", async () => {
    const { c, requests } = client([{ text: "final" }]);
    const res = await complete(c, { ...REQ, toolChoice: "none" });
    expect(res).toMatchObject({ ok: true, text: "final" });
    expect(requests[0]!.body["tools"]).toBeUndefined();
    expect(requests[0]!.body["tool_choice"]).toBeUndefined();
  });

  test("assistant tool calls and tool results map to tool_calls / role:tool messages", async () => {
    const { c, requests } = client([{ text: "ok" }]);
    await complete(c, {
      ...REQ,
      messages: [
        { role: "user", content: "find tea" },
        { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "memory_search", input: { query: "tea" } }] },
        { role: "tool", results: [{ callId: "call_1", name: "memory_search", content: "oolong" }] },
      ],
    });
    const messages = requests[0]!.body["messages"] as Array<Record<string, unknown>>;
    const assistant = messages.find((m) => m["role"] === "assistant")!;
    expect((assistant["tool_calls"] as Array<{ id: string }>)[0]!.id).toBe("call_1");
    const tool = messages.find((m) => m["role"] === "tool")!;
    expect(tool).toMatchObject({ tool_call_id: "call_1", content: "oolong" });
  });

  test("a loopback endpoint sends no Authorization header", async () => {
    const { c, requests } = client([{ text: "hi" }]);
    await complete(c, REQ);
    expect(requests[0]!.headers.get("authorization")).toBeNull();
  });

  test("a remote endpoint sends the COMPAT_<NAME>_API_KEY from the Keychain as a bearer token", async () => {
    const { c, requests } = client([{ text: "hi" }], {
      endpoint: DEEPSEEK,
      secret: "COMPAT_DEEPSEEK_API_KEY",
      resolverOpts: { keychainGet: (_s, account) => (account === "COMPAT_DEEPSEEK_API_KEY" ? { ok: true, value: "sk-ds-test-1" } : { ok: false, reason: "missing" }) },
    });
    await complete(c, REQ);
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer sk-ds-test-1");
  });
});

describe("local thinking models (Qwen3 on Ollama)", () => {
  test("the ollama profile asks for no thinking (reasoning_effort none); a generic endpoint sends nothing", async () => {
    const local = client([{ text: "hi" }]);
    await complete(local.c, REQ);
    expect(local.requests[0]!.body["reasoning_effort"]).toBe("none");
    const remote = client([{ text: "hi" }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    await complete(remote.c, REQ);
    expect(remote.requests[0]!.body["reasoning_effort"]).toBeUndefined();
  });

  test("provider options use the key the AI SDK expects, so no deprecation warning is logged", async () => {
    const g = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
    const prev = g.AI_SDK_LOG_WARNINGS;
    const seen: unknown[] = [];
    g.AI_SDK_LOG_WARNINGS = (o: { warnings: unknown[] }) => seen.push(...o.warnings);
    try {
      const local = client([{ text: "hi" }]);
      await complete(local.c, REQ);
      expect(local.requests[0]!.body["reasoning_effort"]).toBe("none");
      expect(seen.filter((w) => (w as { type?: string }).type === "deprecated")).toEqual([]);
    } finally {
      g.AI_SDK_LOG_WARNINGS = prev;
    }
  });

  test("a generic endpoint keeps a literal tag in prose (stripping is an Ollama-profile quirk)", async () => {
    const { c } = client([{ text: "The <tool_call> tag wraps a call." }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    expect(await complete(c, REQ)).toMatchObject({ ok: true, text: "The <tool_call> tag wraps a call." });
  });

  test("<think> blocks and unparsed <tool_call> text never reach the reply", async () => {
    const { c } = client([{ text: "<think>\nplan the answer\n</think>\n\nHello <tool_call>{\"name\":\"x\"}</tool_call>there" }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, text: "Hello there" });
  });

  test("tool calls that arrive with finish_reason stop still count as a tool round", async () => {
    const { c } = client([{ toolCalls: [{ id: "call_2", name: "memory_search", args: { query: "tea" } }], finish: "stop" }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, stopReason: "tool_use", toolCalls: [{ id: "call_2" }] });
  });

  test("forced final without tools: a tool call the model emits anyway is dropped, not dispatched", async () => {
    const { c } = client([{ toolCalls: [{ id: "call_3", name: "memory_search", args: { query: "tea" } }], text: "Here you go." }]);
    const res = await complete(c, { ...REQ, toolChoice: "none" });
    expect(res).toMatchObject({ ok: true, text: "Here you go.", toolCalls: [] });
  });
});

describe("stream → events", () => {
  test("text, stop reason and usage", async () => {
    const { c } = client([{ text: "hello there", usage: { prompt: 12, completion: 3 } }]);
    const res = await complete(c, REQ);
    expect(res).toEqual({
      ok: true,
      text: "hello there",
      toolCalls: [],
      stopReason: "end",
      usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
  });

  test("a tool call arrives with parsed input and stop reason tool_use", async () => {
    const { c } = client([{ toolCalls: [{ id: "call_9", name: "memory_search", args: { query: "tea" } }] }]);
    const res = await complete(c, REQ);
    expect(res).toMatchObject({ ok: true, stopReason: "tool_use", toolCalls: [{ id: "call_9", name: "memory_search", input: { query: "tea" } }] });
  });

  test("length finish maps to max_tokens", async () => {
    const { c } = client([{ text: "cut", finish: "length" }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, stopReason: "max_tokens" });
  });

  test("capabilities follow the tools option; no prompt caching", () => {
    expect(client([], { tools: false }).c.capabilities).toEqual({ tools: false, streaming: true, promptCaching: false });
    expect(client([]).c.ref).toEqual({ provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", local: true });
  });
});

describe("errors are typed events, never throws", () => {
  test.each([
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limit"],
    [400, "bad_request"],
    [404, "bad_request"],
    [500, "unavailable"],
  ] as const)("HTTP %d → %s", async (status, kind) => {
    const { c } = client([{ status }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind });
  });

  test("a refused loopback connection names the local server", async () => {
    const { c } = client([{ networkError: true }]);
    expect(await complete(c, REQ)).toEqual({
      ok: false,
      kind: "unavailable",
      detail: "local model server not reachable at http://127.0.0.1:11434/v1",
    });
  });

  test("a running local server that sends a malformed stream is not reported as unreachable", async () => {
    const { c } = client([{ rawSse: "data: {not json\n\ndata: [DONE]\n\n" }]);
    const res = await complete(c, REQ);
    expect(res.ok).toBe(false);
    expect(res.ok ? "" : res.detail).not.toContain("not reachable");
  });

  test("a refused remote connection says the provider is not reachable", async () => {
    const { c } = client([{ networkError: true }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider not reachable" });
  });

  test("remote endpoint without a key: no network call, auth error with the keychain-set fix", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { c, requests } = client([{ text: "never" }], {
        endpoint: DEEPSEEK,
        secret: "COMPAT_DEEPSEEK_API_KEY",
        resolverOpts: { keychainGet: () => ({ ok: false, reason: "missing" }) },
      });
      const res = await complete(c, REQ);
      expect(res).toMatchObject({ ok: false, kind: "auth" });
      expect(res.ok ? "" : res.detail).toContain("keychain-set compat:deepseek");
      expect(requests).toHaveLength(0);
    } finally {
      err.mockRestore();
    }
  });

  test("a failed call never prints the prompt or the key", async () => {
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" "))),
    );
    try {
      const { c } = client([{ status: 500 }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-secret" });
      await complete(c, REQ);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const all = lines.join("\n");
    expect(all).not.toContain("SYSTEM PROMPT");
    expect(all).not.toContain("sk-ds-test-secret");
  });
});

describe("request timeout", () => {
  test("a stalled response ends as an unavailable error instead of hanging", async () => {
    const { c } = client([{ hang: true }], { timeoutMs: 50 });
    expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider timed out" });
  });
});

describe("cost", () => {
  test("a local model records estUsd 0 and its endpoint", async () => {
    const records: CostRecord[] = [];
    const { c } = client([{ text: "hi", usage: { prompt: 100, completion: 10 } }]);
    await complete(withCostRecording(c, "brain", (r) => records.push(r)), REQ);
    expect(records[0]).toMatchObject({ provider: "openai-compat", model: "qwen3:8b", endpoint: "ollama", estUsd: 0, inputTokens: 100, ok: true });
  });

  test("an unknown remote model records estUsd null", async () => {
    const records: CostRecord[] = [];
    const { c } = client([{ text: "hi" }], { endpoint: DEEPSEEK, apiKey: "sk-ds-test-x" });
    await complete(withCostRecording(c, "brain", (r) => records.push(r)), REQ);
    expect(records[0]!.estUsd).toBeNull();
  });
});

describe("stall limits", () => {
  test("a local endpoint waits much longer in silence (cold model load, buffered tool calls); a remote one uses the defaults", () => {
    expect(stallLimitsFor(OLLAMA)).toEqual(LOCAL_STALL);
    expect(LOCAL_STALL.firstByteMs).toBeGreaterThanOrEqual(120_000);
    expect(stallLimitsFor(DEEPSEEK)).toEqual({});
    expect(stallLimitsFor(OLLAMA, { firstByteMs: 5 })).toEqual({ firstByteMs: 5 });
  });
});

describe("the price the provider reports", () => {
  const OPENROUTER = { name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", loopback: false, profile: "generic" } as const;
  const reply = (usage: Record<string, unknown>) =>
    [
      { choices: [{ index: 0, delta: { role: "assistant", content: "hi" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, ...usage } },
    ]
      .map((c) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", ...c })}\n\n`)
      .join("") + "data: [DONE]\n\n";

  test.each([
    ["the charge", OPENROUTER, { cost: 0.0042 }, 0.0042],
    ["a free model", OPENROUTER, { cost: 0 }, 0],
    ["the person's own provider key: the fee and what that provider charges", OPENROUTER, { cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } }, 0.021],
    ["own provider key, that provider's charge missing", OPENROUTER, { cost: 0.001, is_byok: true }, undefined],
    ["no cost", OPENROUTER, {}, undefined],
    ["a cost that is not a price", OPENROUTER, { cost: "free" }, undefined],
    ["another server's cost field", DEEPSEEK, { cost: 0.0042 }, undefined],
  ] as const)("%s", async (_name, endpoint, usage, usd) => {
    const { c } = client([{ rawSse: reply(usage) }], { endpoint, apiKey: "test-key" });
    const res = await complete(c, REQ);
    expect(res.ok && res.usage.outputTokens).toBe(2);
    expect(res.ok ? res.usage.chargedUsd : "failed").toBe(usd);
  });
});
