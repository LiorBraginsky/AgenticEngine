import { beforeEach, describe, expect, test } from "bun:test";
import { fakeXaiFetch, type FakeXaiModels, type FakeXaiReply } from "../../../../../test-setup/model-fakes/fake-xai-fetch.js";
import { _resetMemo } from "../../secrets/index.js";
import { complete } from "../complete.js";
import { estimateUsd } from "../cost.js";
import type { ModelEvent, ModelRequest } from "../types.js";
import { createXaiModelClient, type XaiClientOptions } from "./xai.js";

const KEY = ["not", "a", "real", "key"].join("-");
const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 512,
};

function client(replies: FakeXaiReply[], over: Partial<XaiClientOptions> = {}, models?: FakeXaiModels) {
  const fake = fakeXaiFetch(replies, models);
  return { ...fake, c: createXaiModelClient({ model: "grok-4.7", apiKey: KEY, fetch: fake.fetch, maxRetries: 0, ...over }) };
}

beforeEach(() => _resetMemo());

describe("request on the wire", () => {
  test("the given address, a bearer key, tools, max tokens and low reasoning, and nothing is stored", async () => {
    const { c, requests, listAsked } = client([{ text: "hi" }]);
    expect((await complete(c, REQ)).ok).toBe(true);
    const [r] = requests;
    expect(r!.url).toBe("https://api.grok.com/v1/responses");
    expect(r!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(r!.body).toMatchObject({ model: "grok-4.7", store: false, max_output_tokens: 512, reasoning: { effort: "low" }, tools: [{ name: "memory_search" }] });
    expect(JSON.stringify(r!.body["input"])).toContain("SYSTEM PROMPT");
    expect(listAsked()).toBe(0);
  });

  test("the cache key is one random string for the whole process, so requests reach the same server", async () => {
    const one = client([{ text: "a" }, { text: "b" }]);
    const two = client([{ text: "c" }], { model: "grok-4.3" });
    await complete(one.c, REQ);
    await complete(one.c, { ...REQ, messages: [{ role: "user", content: "something else" }] });
    await complete(two.c, REQ);
    const keys = [...one.requests, ...two.requests].map((r) => r.body["prompt_cache_key"]);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(new Set(keys).size).toBe(1);
  });

  test("the key comes from the Keychain account MODEL_XAI_API_KEY", async () => {
    const { c, requests } = client([{ text: "hi" }], {
      apiKey: undefined,
      resolverOpts: { keychainGet: (_s, account) => (account === "MODEL_XAI_API_KEY" ? { ok: true, value: KEY } : { ok: false, reason: "missing" }) },
    });
    await complete(c, REQ);
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("an empty key fails as auth and sends nothing", async () => {
    const { c, requests } = client([{ text: "hi" }], { apiKey: "" });
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind: "auth" });
    expect(requests).toHaveLength(0);
  });
});

describe("a model we did not pick", () => {
  const listed = (...reasoning_effort: string[]): FakeXaiModels => () =>
    Response.json({ data: [null, { id: "grok-9", aliases: ["grok-next"], capabilities: { reasoning_effort } }, { id: "grok-plain" }] });

  test.each([
    ["offers low", "grok-9", listed("low", "high"), { effort: "low" }],
    ["offers low under its other name", "grok-next", listed("low"), { effort: "low" }],
    ["offers only high", "grok-9", listed("high"), undefined],
    ["says nothing about effort", "grok-plain", listed("low"), undefined],
    ["is not in the list", "grok-gone", listed("low"), undefined],
  ] as const)("its entry %s", async (_name, model, models, reasoning) => {
    const { c, requests, listAsked } = client([{ text: "a" }, { text: "b" }], { model }, models);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, text: "a" });
    expect(await complete(c, REQ)).toMatchObject({ ok: true, text: "b" });
    expect(requests.map((r) => r.body["reasoning"])).toStrictEqual([reasoning, reasoning]);
    expect(listAsked()).toBe(1);
  });

  test.each([
    ["refused", () => Response.json({ error: "no" }, { status: 403 })],
    ["broken", () => new Response("<html>")],
    ["unreachable", () => Promise.reject(new TypeError("no network"))],
  ] as const)("a list that is %s costs the answer nothing, and is asked for again next time", async (_name, models) => {
    const { c, requests, listAsked } = client([{ text: "hi" }], { model: "grok-9" }, models);
    await complete(c, REQ);
    expect(await complete(c, REQ)).toMatchObject({ ok: true, text: "hi" });
    expect(requests.map((r) => "reasoning" in r.body)).toEqual([false, false]);
    expect(listAsked()).toBe(2);
  });
});

test("the answer arrives piece by piece", async () => {
  const { c } = client([{ text: "one two three" }]);
  const events: ModelEvent[] = [];
  for await (const e of c.stream(REQ)) events.push(e);
  expect(events.map((e) => (e.type === "text" ? e.delta : e.type))).toEqual(["one ", "two ", "three", "done"]);
});

test("a tool call goes out and its result comes back inline, with no stored item named", async () => {
  const { c, requests } = client([{ toolCalls: [{ name: "memory_search", args: { query: "tea" } }] }, { text: "oolong it is" }]);
  const first = await complete(c, REQ);
  if (!first.ok) throw new Error("first call failed");
  expect(first).toMatchObject({ stopReason: "tool_use", toolCalls: [{ name: "memory_search", input: { query: "tea" } }] });
  const callId = first.toolCalls[0]!.id;
  const second = await complete(c, {
    ...REQ,
    messages: [
      { role: "user", content: "find tea" },
      { role: "assistant", content: "", toolCalls: first.toolCalls },
      { role: "tool", results: [{ callId, name: "memory_search", content: "oolong" }] },
    ],
  });
  expect(second).toMatchObject({ ok: true, text: "oolong it is", stopReason: "end" });
  const input = requests[1]!.body["input"] as Array<Record<string, unknown>>;
  expect(input).toContainEqual(expect.objectContaining({ type: "function_call", call_id: callId, name: "memory_search", arguments: JSON.stringify({ query: "tea" }) }));
  expect(input).toContainEqual(expect.objectContaining({ type: "function_call_output", call_id: callId, output: "oolong" }));
  expect(JSON.stringify(input)).not.toContain("item_reference");
});

describe("cost", () => {
  const usage = { input: 1_000_000, output: 0 };
  test.each([
    ["what was charged, not what the table says", { ...usage, ticks: 37_756_000 }, 0.0037756],
    ["a request that cost nothing", { ...usage, ticks: 0 }, 0],
    ["unknown when the reply names no charge, although the model has a price", usage, null],
    ["unknown when the charge makes no sense", { ...usage, ticks: -1 }, null],
  ] as const)("%s", async (_name, sent, usd) => {
    const { c } = client([{ text: "hi", usage: sent }]);
    const res = await complete(c, REQ);
    if (!res.ok) throw new Error("call failed");
    expect(res.usage).toMatchObject({ inputTokens: 1_000_000, outputTokens: 0 });
    expect(estimateUsd(c.ref, res.usage)).toBe(usd);
  });
});
