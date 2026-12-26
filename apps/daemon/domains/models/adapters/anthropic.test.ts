import { test, expect, describe, spyOn } from "bun:test";
import { tracingChannel } from "node:diagnostics_channel";
import { AI_SDK_TELEMETRY_TRACING_CHANNEL } from "ai";
import { ALWAYS_THINKING_HEADROOM_TOKENS, createAnthropicModelClient } from "./anthropic.js";
import { complete } from "../complete.js";
import { fakeAnthropicFetch, type FakeAnthropicResponse } from "../../../../../test-setup/model-fakes/fake-anthropic-fetch.js";
import type { ModelRequest } from "../types.js";

function scripted(responses: FakeAnthropicResponse[]) {
  const bodies: Array<Record<string, unknown>> = [];
  let i = 0;
  const fetch = fakeAnthropicFetch({
    messages: {
      create: (params) => {
        bodies.push(params as Record<string, unknown>);
        return responses[Math.min(i++, responses.length - 1)]!;
      },
    },
  });
  return { fetch, bodies };
}

const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  cacheSystem: true,
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 1024,
};

describe("request body on the wire", () => {
  test("ANTHROPIC_BASE_URL in the environment cannot redirect the key to another host", async () => {
    const prev = process.env["ANTHROPIC_BASE_URL"];
    process.env["ANTHROPIC_BASE_URL"] = "http://proxy.example.test/v1";
    try {
      const { fetch } = scripted([{ content: [{ type: "text", text: "hi" }] }]);
      const urls: string[] = [];
      const recording = ((input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        urls.push(input instanceof Request ? input.url : String(input));
        return fetch(input, init);
      }) as typeof globalThis.fetch;
      const c = createAnthropicModelClient({ model: "claude-sonnet-4-6", apiKey: "sk-ant-test-x", fetch: recording, maxRetries: 0 });
      await complete(c, REQ);
      expect(urls).toEqual(["https://api.anthropic.com/v1/messages"]);
    } finally {
      if (prev === undefined) delete process.env["ANTHROPIC_BASE_URL"];
      else process.env["ANTHROPIC_BASE_URL"] = prev;
    }
  });

  test("model, max_tokens, thinking disabled, cached system block, tools as input_schema", async () => {
    const { fetch, bodies } = scripted([{ content: [{ type: "text", text: "hi" }] }]);
    const c = createAnthropicModelClient({ model: "claude-sonnet-4-6", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    await complete(c, REQ);
    const b = bodies[0]!;
    expect(b["model"]).toBe("claude-sonnet-4-6");
    expect(b["max_tokens"]).toBe(1024);
    expect(b["thinking"]).toEqual({ type: "disabled" });
    expect(b["system"]).toEqual([{ type: "text", text: "SYSTEM PROMPT", cache_control: { type: "ephemeral" } }]);
    const tools = b["tools"] as Array<{ name: string; input_schema: unknown }>;
    expect(tools.map((t) => t.name)).toEqual(["memory_search"]);
    expect(tools[0]!.input_schema).toEqual(REQ.tools![0]!.inputSchema);
    expect(b["tool_choice"] === undefined || (b["tool_choice"] as { type: string }).type === "auto").toBe(true);
  });

  test("text that changes stands outside the cached instructions, and the conversation is cached to its last message", async () => {
    const { fetch, bodies } = scripted([{ content: [{ type: "text", text: "hi" }] }]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    const cached = { ...REQ, system: "FIXED\n\nCHANGING", fixedSystemChars: 5, cacheMessages: true };
    await complete(c, { ...cached, messages: [{ role: "user", content: "one" }, { role: "assistant", content: "two" }, { role: "user", content: "three" }] });
    await complete(c, {
      ...cached,
      messages: [
        { role: "user", content: "one" },
        { role: "assistant", content: "", toolCalls: [{ id: "a", name: "memory_search", input: {} }, { id: "b", name: "memory_search", input: {} }] },
        { role: "tool", results: [{ callId: "a", name: "memory_search", content: "A" }, { callId: "b", name: "memory_search", content: "B" }] },
      ],
    });
    await complete(c, REQ);
    const mark = { type: "ephemeral" };
    expect(bodies[0]!["system"]).toStrictEqual([{ type: "text", text: "FIXED", cache_control: mark }, { type: "text", text: "\n\nCHANGING" }]);
    const marks = bodies.map((b) => (b["messages"] as Array<{ content: Array<{ cache_control?: unknown }> }>).map((m) => m.content.map((part) => part.cache_control)));
    expect(marks).toStrictEqual([[[undefined], [undefined], [mark]], [[undefined], [undefined, undefined], [undefined, mark]], [[undefined]]]);
  });

  test("every model gets the least thinking it accepts, and room for the thinking it can't turn off", async () => {
    const off = { thinking: "disabled", effort: undefined, maxTokens: 1024 };
    const always = { thinking: undefined, effort: { effort: "low" }, maxTokens: 1024 + ALWAYS_THINKING_HEADROOM_TOKENS };
    const cases: Array<[string, { thinking: string | undefined; effort: unknown; maxTokens: unknown }]> = [
      ["claude-sonnet-4-6", off],
      ["claude-haiku-4-5", off],
      ["claude-haiku-5-5", off],
      ["claude-sonnet-5-5", { ...off, thinking: "between_tools" }],
      ["claude-opus-5-5", always],
      ["claude-sonnet-5-6", { ...always, thinking: "adaptive" }],
      ["claude-opus-5-6", { ...always, thinking: "adaptive" }],
      ["claude-haiku-4-5-20251001", { ...always, effort: undefined }],
      ["claude-not-released-yet", { ...always, effort: undefined }],
    ];
    for (const [model, expected] of cases) {
      const { fetch, bodies } = scripted([{ content: [{ type: "text", text: "hi" }] }]);
      const c = createAnthropicModelClient({ model, apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
      const r = await complete(c, REQ);
      expect(r.ok).toBe(true);
      const { thinking, output_config: effort, max_tokens: maxTokens } = bodies[0]!;
      expect({ model, sent: { thinking: (thinking as { type: string } | undefined)?.type, effort, maxTokens } }).toEqual({ model, sent: expected });
    }
  });

  test("no AI SDK warning about thinking for any model: we send the option the model accepts", async () => {
    const warned = spyOn(process, "emitWarning").mockImplementation(() => undefined);
    try {
      for (const model of ["claude-sonnet-4-6", "claude-sonnet-5-5", "claude-opus-5-5", "claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-fable-5-2"]) {
        const { fetch } = scripted([{ content: [{ type: "text", text: "hi" }] }]);
        const c = createAnthropicModelClient({ model, apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
        expect((await complete(c, REQ)).ok).toBe(true);
      }
      const aboutThinking = warned.mock.calls.map((call) => String(call[0])).filter((m) => m.includes("thinking"));
      expect(aboutThinking).toEqual([]);
    } finally {
      warned.mockRestore();
    }
  });

  test("two text blocks are kept and separated, not glued together", async () => {
    const { fetch } = scripted([{ content: [{ type: "text", text: "Sure." }, { type: "text", text: "Done." }] }]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    const r = await complete(c, REQ);
    expect(r.ok && r.text).toBe("Sure.\n\nDone.");
  });

  test("toolChoice none keeps tools declared and sends tool_choice {type:none}", async () => {
    const { fetch, bodies } = scripted([{ content: [{ type: "text", text: "final" }] }]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    await complete(c, { ...REQ, toolChoice: "none" });
    expect((bodies[0]!["tools"] as unknown[]).length).toBe(1);
    expect(bodies[0]!["tool_choice"]).toEqual({ type: "none" });
  });

  test("assistant tool calls and tool results map to tool_use / tool_result blocks", async () => {
    const { fetch, bodies } = scripted([{ content: [{ type: "text", text: "ok" }] }]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    await complete(c, {
      ...REQ,
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "", toolCalls: [{ id: "tu1", name: "memory_search", input: { query: "q" } }] },
        { role: "tool", results: [{ callId: "tu1", name: "memory_search", content: "{\"ok\":true}" }] },
      ],
    });
    const msgs = bodies[0]!["messages"] as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[1]!.content).toEqual([{ type: "tool_use", id: "tu1", name: "memory_search", input: { query: "q" } }]);
    expect(msgs[2]!.role).toBe("user");
    expect(msgs[2]!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "tu1", content: "{\"ok\":true}" });
  });

  test("the resolved key (not the explicit one) reaches x-api-key when apiKey is omitted", async () => {
    let seen: string | null = null;
    const fetch = fakeAnthropicFetch({ messages: { create: () => ({ content: [{ type: "text", text: "x" }] }) } }, { onApiKey: (k) => { seen = k; } });
    const c = createAnthropicModelClient({
      model: "m",
      fetch,
      maxRetries: 0,
      resolverOpts: { keychainGet: () => ({ ok: true, value: "sk-ant-test-from-keychain" }) },
    });
    const { _resetMemo } = await import("../../secrets/index.js");
    _resetMemo();
    try {
      const r = await complete(c, REQ);
      expect(r.ok).toBe(true);
      expect(seen === "sk-ant-test-from-keychain").toBe(true);
    } finally {
      _resetMemo();
    }
  });
});

describe("stream → events", () => {
  test("text, tool calls, stop reason and usage (cache tokens separated)", async () => {
    const { fetch } = scripted([
      {
        content: [{ type: "text", text: "Let me look." }, { type: "tool_use", id: "tu9", name: "memory_search", input: { query: "blue" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 100, output_tokens: 7, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 },
      },
    ]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    const r = await complete(c, REQ);
    expect(r).toEqual({
      ok: true,
      text: "Let me look.",
      toolCalls: [{ id: "tu9", name: "memory_search", input: { query: "blue" } }],
      stopReason: "tool_use",
      usage: { inputTokens: 100, outputTokens: 7, cacheReadTokens: 40, cacheWriteTokens: 5 },
    });
  });

  test("a tool call is only reported: the SDK itself never executes a tool", async () => {
    const operations: string[] = [];
    const record = { start: (message: unknown) => void operations.push((message as { type: string }).type) };
    const channel = tracingChannel(AI_SDK_TELEMETRY_TRACING_CHANNEL);
    channel.start.subscribe(record.start);
    try {
      const { fetch } = scripted([
        { content: [{ type: "tool_use", id: "tu1", name: "memory_search", input: { query: "blue" } }], stop_reason: "tool_use" },
      ]);
      const c = createAnthropicModelClient({ model: "m", apiKey: "test-key", fetch, maxRetries: 0 });
      const r = await complete(c, REQ);
      expect(r.ok && r.toolCalls.map((t) => t.name)).toEqual(["memory_search"]);
    } finally {
      channel.start.unsubscribe(record.start);
    }
    expect(operations).toEqual(["streamText", "step", "languageModelCall"]);
  });

  test("toolChoice none + a stray tool call: keep the text, drop the call, no error", async () => {
    const { fetch } = scripted([
      { content: [{ type: "text", text: "Final answer." }, { type: "tool_use", id: "x", name: "memory_search", input: { query: "q" } }], stop_reason: "tool_use" },
    ]);
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch, maxRetries: 0 });
    const r = await complete(c, { ...REQ, toolChoice: "none" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).toBe("Final answer.");
      expect(r.toolCalls).toEqual([]);
    }
  });
});

describe("errors are typed events, never throws", () => {
  function failing(status: number | undefined) {
    return fakeAnthropicFetch({
      messages: {
        create: () => {
          throw Object.assign(new Error("boom"), status === undefined ? {} : { status });
        },
      },
    });
  }
  test.each([
    [401, "auth", "invalid/missing API key"],
    [429, "rate_limit", "rate limited"],
    [500, "unavailable", "provider unavailable"],
    [undefined, "unavailable", "provider unavailable"],
  ] as const)("HTTP %p → %s", async (status, kind, detail) => {
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch: failing(status), maxRetries: 0 });
    expect(await complete(c, REQ)).toEqual({ ok: false, kind, detail });
  });

  test("empty key: no network call, named auth error", async () => {
    let called = false;
    const fetch = fakeAnthropicFetch({ messages: { create: () => { called = true; return { content: [] }; } } });
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const c = createAnthropicModelClient({ model: "m", apiKey: "", fetch, maxRetries: 0 });
      const r = await complete(c, REQ);
      expect(called).toBe(false);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.kind).toBe("auth");
        expect(r.detail).toContain("ANTHROPIC_API_KEY");
      }
    } finally {
      err.mockRestore();
    }
  });

  test("a failed call never prints the prompt or the key (the SDK's default error log is off)", async () => {
    const logged: string[] = [];
    const spies = (["error", "log", "warn", "info"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }),
    );
    try {
      const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-secret", fetch: failing(401), maxRetries: 0 });
      await complete(c, { ...REQ, messages: [{ role: "user", content: "MY PRIVATE MEMORY" }] });
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const all = logged.join("\n");
    expect(all).not.toContain("MY PRIVATE MEMORY");
    expect(all).not.toContain("SYSTEM PROMPT");
    expect(all).not.toContain("sk-ant-test-secret");
  });
});

describe("request timeout", () => {
  test("a stalled response ends as an unavailable error instead of hanging", async () => {
    const stalled = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof globalThis.fetch;
    const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch: stalled, maxRetries: 0, timeoutMs: 50 });
    const r = await complete(c, REQ);
    expect(r).toEqual({ ok: false, kind: "unavailable", detail: "provider timed out" });
  });
});

describe("stall watch (silence, not total time)", () => {
  test("no response headers within the first-byte limit → unavailable, one request, no retry", async () => {
    let calls = 0;
    const silent = ((_input: unknown, init?: RequestInit) => {
      calls++;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as typeof globalThis.fetch;
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const c = createAnthropicModelClient({ model: "m", apiKey: "sk-ant-test-x", fetch: silent, maxRetries: 2, stall: { firstByteMs: 50 } });
      expect(await complete(c, REQ)).toEqual({ ok: false, kind: "unavailable", detail: "provider sent no response in 50ms" });
      expect(calls).toBe(1);
    } finally {
      err.mockRestore();
    }
  });
});
