/**
 * Google (Gemini) adapter (Phase 2 S2d): the REAL AI SDK + @ai-sdk/google stack against a
 * fake Gemini endpoint. Same scripted cases as the other adapters: text, tool round, forced
 * final, thought signatures, errors, timeout, keys, cost.
 */
import { test, expect, describe, spyOn, beforeEach } from "bun:test";
import { GEMINI_THINKING_HEADROOM_TOKENS, createGoogleModelClient, type GoogleClientOptions } from "./google.js";
import { complete } from "../complete.js";
import { withCostRecording, type CostRecord } from "../cost.js";
import { fakeGoogleFetch, type FakeGoogleReply } from "../testing/fake-google-fetch.js";
import { _resetMemo } from "../../secrets/cloud-secrets.js";
import type { ModelRequest } from "../types.js";

const MODEL = "gemini-3.8-flash";

const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 512,
};

function client(replies: FakeGoogleReply[], over: Partial<GoogleClientOptions> = {}) {
  const fake = fakeGoogleFetch(replies);
  const c = createGoogleModelClient({ model: MODEL, apiKey: "AIza-test-key", fetch: fake.fetch, maxRetries: 0, ...over });
  return { c, requests: fake.requests };
}

type Part = Record<string, unknown>;
type Content = { role: string; parts: Part[] };

beforeEach(() => _resetMemo());

describe("request on the wire", () => {
  test("streamGenerateContent URL, key header, system instruction, tools, max tokens, low thinking", async () => {
    const { c, requests } = client([{ text: "hi" }]);
    await complete(c, REQ);
    const r = requests[0]!;
    expect(r.url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`);
    expect(r.headers.get("x-goog-api-key")).toBe("AIza-test-key");
    expect(r.body["systemInstruction"]).toEqual({ parts: [{ text: "SYSTEM PROMPT" }] });
    const gen = r.body["generationConfig"] as Record<string, unknown>;
    // Gemini counts thinking against maxOutputTokens: the reply keeps its full budget on top.
    expect(gen["maxOutputTokens"]).toBe(512 + GEMINI_THINKING_HEADROOM_TOKENS);
    expect(gen["thinkingConfig"]).toEqual({ thinkingLevel: "low" });
    const tools = r.body["tools"] as Array<{ functionDeclarations: Array<{ name: string }> }>;
    expect(tools[0]!.functionDeclarations.map((f) => f.name)).toEqual(["memory_search"]);
  });

  test("forced final keeps tools declared and sets function calling mode NONE", async () => {
    const { c, requests } = client([{ text: "final" }]);
    await complete(c, { ...REQ, toolChoice: "none" });
    expect((requests[0]!.body["tools"] as unknown[]).length).toBe(1);
    expect(requests[0]!.body["toolConfig"]).toEqual({ functionCallingConfig: { mode: "NONE" } });
  });

  test("the key comes from the Keychain account GOOGLE_API_KEY", async () => {
    const { c, requests } = client([{ text: "hi" }], {
      apiKey: undefined,
      resolverOpts: { keychainGet: (_s, account) => (account === "GOOGLE_API_KEY" ? { ok: true, value: "AIza-from-keychain" } : { ok: false, reason: "missing" }) },
    });
    await complete(c, REQ);
    expect(requests[0]!.headers.get("x-goog-api-key")).toBe("AIza-from-keychain");
  });

  test("no AI SDK warnings (deprecated, unsupported or remapped options) on a normal call", async () => {
    const g = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
    const prev = g.AI_SDK_LOG_WARNINGS;
    const seen: unknown[] = [];
    g.AI_SDK_LOG_WARNINGS = (o: { warnings: unknown[] }) => seen.push(...o.warnings);
    try {
      const { c } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" }, thoughtSignature: "sig-1" }] }, { text: "done" }]);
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
    const res = await complete(c, REQ);
    expect(res).toMatchObject({ ok: true, stopReason: "tool_use", toolCalls: [{ name: "memory_search", input: { query: "tea" } }] });
  });

  test("the thought signature of a call goes back unchanged when the call is replayed", async () => {
    const { c, requests } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" }, thoughtSignature: "sig-abc" }] }, { text: "ok" }]);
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
    const contents = requests[1]!.body["contents"] as Content[];
    const model = contents.find((m) => m.role === "model")!;
    expect(model.parts[0]).toMatchObject({ functionCall: { name: "memory_search", args: { query: "tea" } }, thoughtSignature: "sig-abc" });
    const fnResponse = contents.flatMap((m) => m.parts).find((p) => "functionResponse" in p);
    expect(fnResponse).toMatchObject({ functionResponse: { name: "memory_search" } });
  });
});

describe("stream → events", () => {
  test("text, stop reason and usage", async () => {
    const { c } = client([{ text: "hello there", usage: { prompt: 12, completion: 3 } }]);
    expect(await complete(c, REQ)).toEqual({
      ok: true,
      text: "hello there",
      toolCalls: [],
      stopReason: "end",
      usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
  });

  test("MAX_TOKENS maps to max_tokens", async () => {
    const { c } = client([{ text: "cut", finish: "MAX_TOKENS" }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, stopReason: "max_tokens" });
  });

  test("ref and capabilities: tools, streaming, no explicit prompt caching", () => {
    const { c } = client([]);
    expect(c.ref).toEqual({ provider: "google", model: MODEL });
    expect(c.capabilities).toEqual({ tools: true, streaming: true, promptCaching: false });
  });
});

describe("errors are typed events, never throws", () => {
  test.each([
    [401, undefined, "auth"],
    [403, undefined, "auth"],
    [400, "API_KEY_INVALID", "auth"],
    [400, undefined, "bad_request"],
    [429, undefined, "rate_limit"],
    [500, undefined, "unavailable"],
    [503, undefined, "unavailable"],
  ] as const)("HTTP %d (%s) → %s", async (status, reason, kind) => {
    const { c } = client([reason ? { status, reason } : { status }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind });
  });

  test("a refused connection says the provider is not reachable", async () => {
    const { c } = client([{ networkError: true }]);
    expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider not reachable" });
  });

  test("no key: no network call, auth error with the keychain-set fix", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { c, requests } = client([{ text: "never" }], { apiKey: undefined, resolverOpts: { keychainGet: () => ({ ok: false, reason: "missing" }) } });
      const res = await complete(c, REQ);
      expect(res).toMatchObject({ ok: false, kind: "auth" });
      expect(res.ok ? "" : res.detail).toContain("keychain-set google");
      expect(requests).toHaveLength(0);
    } finally {
      err.mockRestore();
    }
  });

  test('apiKey "" is a missing key (no Keychain read, no network call), like the Anthropic adapter', async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      let keychainReads = 0;
      const { c, requests } = client([{ text: "never" }], {
        apiKey: "",
        resolverOpts: { keychainGet: () => (keychainReads++, { ok: true, value: "AIza-from-keychain" }) },
      });
      expect(await complete(c, REQ)).toMatchObject({ ok: false, kind: "auth" });
      expect(keychainReads).toBe(0);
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
      const { c } = client([{ status: 400, reason: "API_KEY_INVALID" }], { apiKey: "AIza-test-secret" });
      await complete(c, REQ);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const all = lines.join("\n");
    expect(all).not.toContain("SYSTEM PROMPT");
    expect(all).not.toContain("AIza-test-secret");
  });
});

describe("stall watch (silence, not total time)", () => {
  test("no response at all → unavailable with a clear detail, no retry", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { c, requests } = client([{ hang: true }], { maxRetries: 2, stall: { firstByteMs: 50 } });
      expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider sent no response in 50ms" });
      expect(requests).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
  });
});

describe("request timeout", () => {
  test("a stalled response ends as an unavailable error instead of hanging", async () => {
    const { c } = client([{ hang: true }], { timeoutMs: 50 });
    expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider timed out" });
  });
});

describe("cost", () => {
  test("a priced Gemini model records its estimate", async () => {
    const records: CostRecord[] = [];
    const { c } = client([{ text: "hi", usage: { prompt: 1_000_000, completion: 0 } }]);
    await complete(withCostRecording(c, "brain", (r) => records.push(r)), REQ);
    expect(records[0]).toMatchObject({ provider: "google", model: MODEL, inputTokens: 1_000_000, ok: true });
    expect(records[0]!.estUsd).toBeGreaterThan(0);
  });
});
