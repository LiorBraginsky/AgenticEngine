/**
 * OpenAI adapter (first-party key, Responses API): the REAL AI SDK + @ai-sdk/openai stack
 * against a fake Responses endpoint. Text, tool round, forced final, no server-side storage,
 * errors, stall, keys, cost.
 */
import { test, expect, describe, beforeEach } from "bun:test";
import { createOpenAIModelClient, type OpenAIClientOptions } from "./openai.js";
import { complete } from "../complete.js";
import { estimateUsd } from "../cost.js";
import { fakeOpenAIResponsesFetch, type FakeResponsesReply } from "../testing/fake-openai-responses-fetch.js";
import { _resetMemo } from "../../secrets/cloud-secrets.js";
import type { ModelRequest } from "../types.js";

const MODEL = "gpt-6-luna";

const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 512,
};

function client(replies: FakeResponsesReply[], over: Partial<OpenAIClientOptions> = {}) {
  const fake = fakeOpenAIResponsesFetch(replies);
  const c = createOpenAIModelClient({ model: MODEL, apiKey: "sk-test-openai", fetch: fake.fetch, maxRetries: 0, ...over });
  return { c, requests: fake.requests };
}

beforeEach(() => _resetMemo());

describe("request on the wire", () => {
  test("Responses URL, bearer key, instructions, tools, max tokens, low reasoning, nothing stored", async () => {
    const { c, requests } = client([{ text: "hi" }]);
    const res = await complete(c, REQ);
    expect(res.ok).toBe(true);
    const r = requests[0]!;
    expect(r.url).toBe("https://api.openai.com/v1/responses");
    expect(r.headers.get("authorization")).toBe("Bearer sk-test-openai");
    expect(r.body["model"]).toBe(MODEL);
    expect(r.body["store"]).toBe(false);
    expect(r.body["max_output_tokens"]).toBe(512);
    expect(r.body["reasoning"]).toMatchObject({ effort: "low" });
    expect(JSON.stringify(r.body["input"])).toContain("SYSTEM PROMPT");
    expect((r.body["tools"] as Array<{ name: string }>).map((t) => t.name)).toEqual(["memory_search"]);
  });

  test("OPENAI_BASE_URL in the environment cannot redirect the key to another host", async () => {
    const prev = process.env["OPENAI_BASE_URL"];
    process.env["OPENAI_BASE_URL"] = "http://proxy.example.test/v1";
    try {
      const { c, requests } = client([{ text: "hi" }]);
      await complete(c, REQ);
      expect(requests[0]!.url).toBe("https://api.openai.com/v1/responses");
    } finally {
      if (prev === undefined) delete process.env["OPENAI_BASE_URL"];
      else process.env["OPENAI_BASE_URL"] = prev;
    }
  });

  test("forced final keeps tools declared and sends tool_choice none", async () => {
    const { c, requests } = client([{ text: "final" }]);
    await complete(c, { ...REQ, toolChoice: "none" });
    expect((requests[0]!.body["tools"] as unknown[]).length).toBe(1);
    expect(requests[0]!.body["tool_choice"]).toBe("none");
  });

  test("the key comes from the Keychain account OPENAI_API_KEY", async () => {
    const { c, requests } = client([{ text: "hi" }], {
      apiKey: undefined,
      resolverOpts: { keychainGet: (_s, account) => (account === "OPENAI_API_KEY" ? { ok: true, value: "sk-from-keychain" } : { ok: false, reason: "missing" }) },
    });
    await complete(c, REQ);
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer sk-from-keychain");
  });

  test("an empty key fails as auth and sends nothing", async () => {
    const { c, requests } = client([{ text: "hi" }], { apiKey: "" });
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind: "auth" });
    expect(requests).toHaveLength(0);
  });

  test("no AI SDK warnings on a tool round and its replay", async () => {
    const g = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
    const prev = g.AI_SDK_LOG_WARNINGS;
    const seen: unknown[] = [];
    g.AI_SDK_LOG_WARNINGS = (o: { warnings: unknown[] }) => seen.push(...o.warnings);
    try {
      const { c } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" } }] }, { text: "done" }]);
      const first = await complete(c, REQ);
      if (!first.ok) throw new Error("first call failed");
      await complete(c, {
        ...REQ,
        messages: [
          { role: "user", content: "find tea" },
          { role: "assistant", content: "", toolCalls: first.toolCalls },
          { role: "tool", results: [{ callId: first.toolCalls[0]!.id, name: "memory_search", content: "oolong" }] },
        ],
      });
      expect(seen).toEqual([]);
    } finally {
      g.AI_SDK_LOG_WARNINGS = prev;
    }
  });
});

describe("tool round", () => {
  test("a function call arrives as a tool call with stop reason tool_use", async () => {
    const { c } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" } }] }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, stopReason: "tool_use", toolCalls: [{ name: "memory_search", input: { query: "tea" } }] });
  });

  test("the replay sends the call and its output inline, never a stored item reference", async () => {
    const { c, requests } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" } }] }, { text: "ok" }]);
    const first = await complete(c, REQ);
    if (!first.ok) throw new Error("first call failed");
    await complete(c, {
      ...REQ,
      messages: [
        { role: "user", content: "find tea" },
        { role: "assistant", content: "", toolCalls: first.toolCalls },
        { role: "tool", results: [{ callId: first.toolCalls[0]!.id, name: "memory_search", content: "oolong" }] },
      ],
    });
    const input = requests[1]!.body["input"] as Array<Record<string, unknown>>;
    expect(input.some((i) => i["type"] === "item_reference")).toBe(false);
    expect(input.find((i) => i["type"] === "function_call")).toMatchObject({ name: "memory_search", call_id: first.toolCalls[0]!.id });
    expect(input.find((i) => i["type"] === "function_call_output")).toMatchObject({ call_id: first.toolCalls[0]!.id, output: "oolong" });
  });
});

describe("stream → events", () => {
  test("text, stop reason and usage", async () => {
    const { c } = client([{ text: "hello there", usage: { input: 12, output: 3, cached: 2 } }]);
    expect(await complete(c, REQ)).toEqual({
      ok: true,
      text: "hello there",
      toolCalls: [],
      stopReason: "end",
      // OpenAI's input_tokens includes cached ones; ModelUsage counts uncached input separately.
      usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0 },
    });
  });

  test("an incomplete response (max_output_tokens) maps to max_tokens", async () => {
    const { c } = client([{ text: "cut", incomplete: "max_output_tokens" }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, stopReason: "max_tokens" });
  });

  test("ref and capabilities", () => {
    const { c } = client([]);
    expect(c.ref).toEqual({ provider: "openai", model: MODEL });
    expect(c.capabilities).toEqual({ tools: true, streaming: true, promptCaching: false });
  });
});

describe("errors", () => {
  test.each([
    [401, "auth"],
    [429, "rate_limit"],
    [400, "bad_request"],
    [404, "bad_request"],
    [500, "unavailable"],
  ] as const)("HTTP %d → %s", async (status, kind) => {
    const { c } = client([{ status }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind });
  });

  test("a refused connection → unavailable, provider not reachable", async () => {
    const { c } = client([{ networkError: true }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind: "unavailable", detail: "provider not reachable" });
  });

  test("a silent provider fails on the stall watch, not after minutes", async () => {
    const { c } = client([{ hang: true }], { stall: { firstByteMs: 50, idleMs: 50 } });
    const res = await complete(c, REQ);
    expect(res).toMatchObject({ ok: false, kind: "unavailable" });
    if (!res.ok) expect(res.detail).toContain("no response");
  });
});

test("cost: list prices for the OpenAI models we suggest", () => {
  expect(estimateUsd({ provider: "openai", model: "gpt-6-luna" }, { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeCloseTo(0.6);
});
