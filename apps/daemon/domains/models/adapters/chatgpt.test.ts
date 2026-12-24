import { test, expect, describe, spyOn } from "bun:test";
import {
  createChatGPTModelClient,
  toPlanRouteBody,
  classifyChatGPTError,
  planRouteFetch,
  ChatGPTRequestShapeError,
  TOOL_NAMESPACE,
  type ChatGPTAccessToken,
  type ChatGPTClientOptions,
} from "./chatgpt.js";
import { complete } from "../complete.js";
import { fakeOpenAIResponsesFetch, type FakeResponsesReply } from "../../../../../test-setup/model-fakes/fake-openai-responses-fetch.js";
import type { ModelEvent, ModelRequest } from "../types.js";

const MODEL = "gpt-6.2-sol";

const REQ: ModelRequest = {
  system: "SYSTEM PROMPT",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "memory_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
  maxTokens: 512,
};

const token = (value = "oauth-access-test"): ChatGPTAccessToken => () => Promise.resolve({ ok: true, token: value });

function client(replies: FakeResponsesReply[], over: Partial<ChatGPTClientOptions> = {}) {
  const fake = fakeOpenAIResponsesFetch(replies);
  const c = createChatGPTModelClient({ model: MODEL, accessToken: token(), fetch: fake.fetch, ...over });
  return { c, requests: fake.requests };
}

async function events(c: ReturnType<typeof client>["c"], req: ModelRequest = REQ): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const e of c.stream(req)) out.push(e);
  return out;
}

describe("request on the wire (plan route)", () => {
  test("public Responses URL, OAuth bearer, store off, stream on, no max_output_tokens, tools in one namespace", async () => {
    const { c, requests } = client([{ text: "hi" }]);
    const res = await complete(c, REQ);
    expect(res.ok).toBe(true);
    const r = requests[0]!;
    expect(r.url).toBe("https://api.openai.com/v1/responses");
    expect(r.headers.get("authorization")).toBe("Bearer oauth-access-test");
    expect(r.body["store"]).toBe(false);
    expect(r.body["stream"]).toBe(true);
    expect(r.body["max_output_tokens"]).toBeUndefined();
    expect(r.body["temperature"]).toBeUndefined();
    const tools = r.body["tools"] as Array<{ type: string; name: string; tools?: Array<{ type: string; name: string }> }>;
    expect(tools).toHaveLength(1);
    expect(tools[0]!.type).toBe("namespace");
    expect(tools[0]!.name).toBe(TOOL_NAMESPACE);
    expect(tools[0]!.tools!.map((t) => `${t.type}:${t.name}`)).toEqual(["function:memory_search"]);
    const input = r.body["input"] as Array<{ role?: string }>;
    expect(input.some((i) => i.role === "system")).toBe(false);
    expect(JSON.stringify(input)).toContain("SYSTEM PROMPT");
  });

  test("the token is read for every request, so a refreshed token is used at once", async () => {
    let n = 0;
    const rotating: ChatGPTAccessToken = () => Promise.resolve({ ok: true, token: `tok-${++n}` });
    const { c, requests } = client([{ text: "a" }], { accessToken: rotating });
    await complete(c, REQ);
    await complete(c, REQ);
    expect(requests.map((r) => r.headers.get("authorization"))).toEqual(["Bearer tok-1", "Bearer tok-2"]);
  });

  test("a tool round replays the call inside the namespace", async () => {
    const { c, requests } = client([{ toolCalls: [{ name: "memory_search", args: { query: "x" } }] }, { text: "done" }]);
    const first = await complete(c, REQ);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.toolCalls.map((t) => t.name)).toEqual(["memory_search"]);
    const call = first.toolCalls[0]!;
    await complete(c, {
      ...REQ,
      messages: [
        ...REQ.messages,
        { role: "assistant", content: "", toolCalls: [call] },
        { role: "tool", results: [{ callId: call.id, name: call.name, content: "found" }] },
      ],
    });
    const replayed = (requests[1]!.body["input"] as Array<Record<string, unknown>>).find((i) => i["type"] === "function_call");
    expect(replayed).toMatchObject({ name: "memory_search", namespace: TOOL_NAMESPACE, call_id: call.id });
    expect(JSON.stringify(requests[1]!.body["input"])).not.toContain("item_reference");
  });

  test("forced final keeps the namespace and sends tool_choice none", async () => {
    const { c, requests } = client([{ text: "final" }]);
    await complete(c, { ...REQ, toolChoice: "none" });
    expect(requests[0]!.body["tool_choice"]).toBe("none");
    expect((requests[0]!.body["tools"] as Array<{ type: string }>)[0]!.type).toBe("namespace");
  });
});

describe("toPlanRouteBody (pure)", () => {
  test("drops every field the preview rejects, keeps the rest, does not mutate", () => {
    const body = {
      model: "m",
      input: [{ role: "system", content: "s" }, { role: "user", content: "u" }],
      max_output_tokens: 5,
      temperature: 0.3,
      top_p: 1,
      previous_response_id: "r",
      metadata: {},
      user: "u1",
      store: true,
      reasoning: { effort: "low" },
    };
    const before = JSON.stringify(body);
    const out = toPlanRouteBody(body);
    expect(JSON.stringify(body)).toBe(before);
    expect(Object.keys(out).sort()).toEqual(["input", "model", "reasoning", "store", "stream"]);
    expect(out["store"]).toBe(false);
    expect((out["input"] as Array<{ role: string }>)[0]!.role).toBe("developer");
  });

  test("no tools → no namespace added", () => {
    expect(toPlanRouteBody({ model: "m", input: [] })["tools"]).toBeUndefined();
  });

  test("a function_call for a tool outside this request is left alone", () => {
    const out = toPlanRouteBody({ input: [{ type: "function_call", name: "other", call_id: "c" }], tools: [{ type: "function", name: "mine" }] });
    expect((out["input"] as Array<Record<string, unknown>>)[0]!["namespace"]).toBeUndefined();
  });
});

describe("errors", () => {
  test("no sign-in → auth error, nothing sent", async () => {
    const missing: ChatGPTAccessToken = () => Promise.resolve({ ok: false, detail: "not signed in to ChatGPT; run chatgpt-sign-in" });
    const { c, requests } = client([{ text: "x" }], { accessToken: missing });
    const ev = await events(c);
    expect(ev.at(-1)).toEqual({ type: "error", kind: "auth", detail: "not signed in to ChatGPT; run chatgpt-sign-in" });
    expect(requests).toHaveLength(0);
  });

  test("plan limit after text has streamed → rate_limit error is the last event", async () => {
    const { c } = client([{ textThenFail: "partial ans", code: "subscription_sharing_usage_limit_exceeded" }]);
    const ev = await events(c);
    const last = ev.at(-1)!;
    expect(last.type).toBe("error");
    expect(last).toMatchObject({ kind: "rate_limit", detail: expect.stringContaining("plan usage limit") });
    expect(ev.some((e) => e.type === "done")).toBe(false);
  });

  test("plan limit before any output (429 with code) → rate_limit, one request (no retry)", async () => {
    const { c, requests } = client([
      { status: 429, body: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit", type: "rate_limit" } } },
    ]);
    const res = await complete(c, REQ);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.kind).toBe("rate_limit");
    expect(requests).toHaveLength(1);
  });

  test("admission 401 with a {detail} body → sign in again", async () => {
    const { c } = client([{ status: 401, body: { detail: "nope" } }]);
    const res = await complete(c, REQ);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res).toMatchObject({ kind: "auth", detail: expect.stringContaining("chatgpt-sign-in") });
  });

  test.each([
    [401, "Unauthorized", "auth"],
    [403, "<html><body>Forbidden</body></html>", "auth"],
    [429, "Too many requests", "rate_limit"],
    [502, "<html><body>Bad gateway</body></html>", "unavailable"],
  ] as const)("HTTP %p with a body that is not JSON → the status decides, no throw", async (status, body, kind) => {
    const plain = (() => Promise.resolve(new Response(body, { status, headers: { "content-type": "text/html" } }))) as unknown as typeof globalThis.fetch;
    const { c } = client([], { fetch: plain });
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind });
  });

  test("403 not eligible → auth, says the plan route is not available", async () => {
    const { c } = client([{ status: 403, body: { error: { code: "subscription_sharing_user_not_eligible", message: "x" } } }]);
    expect(await complete(c, REQ)).toMatchObject({ ok: false, kind: "auth", detail: expect.stringContaining("not available") });
  });

  for (const kind of ["error", "response.failed"] as const) {
    test(`plan limit as the first stream frame (${kind}) → rate_limit`, async () => {
      const { c } = client([{ failFirst: kind, code: "subscription_sharing_usage_limit_exceeded" }]);
      const res = await complete(c, REQ);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res).toMatchObject({ kind: "rate_limit", detail: expect.stringContaining("plan usage limit") });
    });
  }

  test("a body that cannot be rewritten is never sent raw", async () => {
    const inner = fakeOpenAIResponsesFetch([{ text: "x" }]);
    const f = planRouteFetch(token(), inner.fetch);
    await expect(f("https://api.openai.com/v1/responses", { method: "POST", body: new Uint8Array([1]) })).rejects.toBeInstanceOf(
      ChatGPTRequestShapeError,
    );
    expect(inner.requests).toHaveLength(0);
    expect(classifyChatGPTError(new ChatGPTRequestShapeError("x")).kind).toBe("bad_request");
  });

  test("the token reaches neither the logs nor the error, on a 401 and a mid-stream failure", async () => {
    const secret = "oauth-SECRET-token-123";
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))),
    );
    try {
      for (const reply of [{ status: 401 }, { textThenFail: "p", code: "subscription_sharing_invalid_user" }] satisfies FakeResponsesReply[]) {
        const { c } = client([reply], { accessToken: token(secret) });
        const ev = await events(c);
        expect(JSON.stringify(ev)).not.toContain(secret);
      }
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(logged.join("\n")).not.toContain(secret);
  });
});

test("the plan's name and sign-in come with the client; without a known sign-in there is none", () => {
  const accessToken = () => Promise.resolve({ ok: true as const, token: "t" });
  const signedIn = createChatGPTModelClient({ model: "m", accessToken, signInId: () => "id" });
  expect([signedIn.taskPlan?.name, signedIn.taskPlan?.signInId()]).toStrictEqual(["ChatGPT", "id"]);
  expect(createChatGPTModelClient({ model: "m", accessToken }).taskPlan?.signInId()).toBeUndefined();
});
