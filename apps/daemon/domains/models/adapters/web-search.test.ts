import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { fakeOpenAIFetch } from "../../../../../test-setup/model-fakes/fake-openai-fetch.js";
import { complete, searchWeb } from "../complete.js";
import { withCostRecording } from "../cost.js";
import { ModelLedger } from "../ledger.js";
import { observeModelClient } from "../observe.js";
import type { ModelClient } from "../types.js";
import { createAnthropicModelClient } from "./anthropic.js";
import { createChatGPTModelClient } from "./chatgpt.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { SourceList } from "./web-search.js";
import { createXaiModelClient } from "./xai.js";

const KEY = "test-key";
const QUERY = "when is the next eclipse";
const A = "https://a.example/one";
const B = "https://b.example/two";

type Frame = Record<string, unknown>;
interface Vendor {
  client(fetch: typeof globalThis.fetch): ModelClient;
  searched: Frame[];
  answeredWithoutSearch: Frame[];
  sources: Array<{ url: string; title?: string }>;
  row: { searches: number | null; est_usd: number | null };
  wire(body: Frame): void;
}

const typed = (type: string, data: Frame): Frame => ({ type, ...data });
const sse = (frames: Frame[]): string =>
  frames.map((f) => `${typeof f["type"] === "string" ? `event: ${f["type"]}\n` : ""}data: ${JSON.stringify(f)}\n\n`).join("");

const anthropicFrames = (blocks: Frame[], searches: number, stop_reason = "end_turn"): Frame[] => [
  typed("message_start", {
    message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 0 } },
  }),
  ...blocks.flatMap((block, index) => {
    const text = block["type"] === "text" ? (block["text"] as string) : undefined;
    return [
      typed("content_block_start", { index, content_block: text === undefined ? block : { type: "text", text: "" } }),
      ...(text === undefined ? [] : [typed("content_block_delta", { index, delta: { type: "text_delta", text } })]),
      typed("content_block_stop", { index }),
    ];
  }),
  typed("message_delta", {
    delta: { stop_reason },
    usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: searches } },
  }),
  typed("message_stop", {}),
];
const anthropicCall: Frame = { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: QUERY } };
const anthropicResult = (content: unknown): Frame => ({ type: "web_search_tool_result", tool_use_id: "srv_1", content });
const page = (url: string, title: string): Frame => ({ type: "web_search_result", url, title, encrypted_content: "x", page_age: null });

const cited = (item: Frame): Frame[] => ((item["content"] ?? []) as Array<{ annotations: Frame[] }>).flatMap((part) => part.annotations);
const responsesFrames = (items: Frame[], usage: Frame = {}): Frame[] => [
  typed("response.created", { response: { id: "r", object: "response", created_at: 1, model: "m", status: "in_progress", output: [] } }),
  ...items.flatMap((item, output_index) => [
    typed("response.output_item.added", { output_index, item: { ...item, status: "in_progress", ...(item["type"] === "message" ? { content: [] } : {}) } }),
    ...(item["type"] === "message"
      ? [
          typed("response.output_text.delta", { item_id: item["id"], output_index, content_index: 0, delta: "In August." }),
          ...cited(item).map((annotation, annotation_index) =>
            typed("response.output_text.annotation.added", { item_id: item["id"], output_index, content_index: 0, annotation_index, annotation }),
          ),
        ]
      : []),
    typed("response.output_item.done", { output_index, item }),
  ]),
  typed("response.completed", {
    response: {
      id: "r",
      object: "response",
      status: "completed",
      output: items,
      usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 100, output_tokens_details: { reasoning_tokens: 0 }, ...usage },
    },
  }),
];
const message: Frame = { type: "message", id: "msg", role: "assistant", status: "completed", content: [{ type: "output_text", text: "In August.", annotations: [] }] };
const searchCall: Frame = {
  type: "web_search_call",
  id: "ws_1",
  status: "completed",
  action: { type: "search", query: QUERY, sources: [{ type: "url", url: A }, { type: "url", url: B }] },
};
const openPage: Frame = { type: "web_search_call", id: "ws_2", status: "completed", action: { type: "open_page", url: A } };
const citing = (...pages: Array<{ url: string; title?: string }>): Frame => ({
  ...message,
  content: [{ type: "output_text", text: "In August.", annotations: pages.map((p) => ({ type: "url_citation", start_index: 0, end_index: 0, ...p })) }],
});
const xaiUsage = (ticks: number, web_search_calls: number): Frame => ({ cost_in_usd_ticks: ticks, server_side_tool_usage_details: { web_search_calls } });

const chatFrames = (annotations: unknown[], usage: Frame): Frame[] => {
  const chunk = (delta: Frame, finish_reason: string | null): Frame => ({
    id: "c",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta, finish_reason }],
  });
  return [
    chunk({ role: "assistant", content: "In August." }, null),
    ...(annotations.length > 0 ? [chunk({ content: "", annotations }, null)] : []),
    chunk({}, "stop"),
    { id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, ...usage } },
  ];
};
const citation = (url: string, title: string): Frame => ({ type: "url_citation", url_citation: { url, title, content: "x", start_index: 0, end_index: 2 } });

const toolTypes = (body: Frame): unknown[] => ((body["tools"] ?? []) as Frame[]).map((t) => t["type"]);

function responsesWire(body: Frame): void {
  expect(body["tools"]).toEqual([{ type: "web_search", external_web_access: false }]);
  expect(body["tool_choice"]).toBe("required");
  expect(body["include"]).toContain("web_search_call.action.sources");
  expect(body["store"]).toBe(false);
}

const VENDORS: Record<string, Vendor> = {
  anthropic: {
    client: (fetch) => createAnthropicModelClient({ model: "claude-sonnet-5-5", apiKey: KEY, maxRetries: 0, fetch }),
    searched: anthropicFrames([anthropicCall, anthropicResult([page(A, "One"), page(B, "Two")]), { type: "text", text: "In August." }], 2),
    answeredWithoutSearch: anthropicFrames([{ type: "text", text: "In August." }], 0),
    sources: [{ url: A, title: "One" }, { url: B, title: "Two" }],
    row: { searches: 2, est_usd: 0.023 },
    wire: (body) => expect(body["tools"]).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 5 }]),
  },
  openai: {
    client: (fetch) => createOpenAIModelClient({ model: "gpt-6.2-sol", apiKey: KEY, maxRetries: 0, fetch }),
    searched: responsesFrames([searchCall, openPage, message]),
    answeredWithoutSearch: responsesFrames([message]),
    sources: [{ url: A }, { url: B }],
    row: { searches: 1, est_usd: 0.013 },
    wire: responsesWire,
  },
  chatgpt: {
    client: (fetch) => createChatGPTModelClient({ model: "gpt-6.2-sol", accessToken: async () => ({ ok: true, token: KEY }), fetch }),
    searched: responsesFrames([searchCall, message]),
    answeredWithoutSearch: responsesFrames([message]),
    sources: [{ url: A }, { url: B }],
    row: { searches: 1, est_usd: null },
    wire: responsesWire,
  },
  xai: {
    client: (fetch) => createXaiModelClient({ model: "grok-4.7", apiKey: KEY, maxRetries: 0, fetch }),
    searched: responsesFrames([searchCall, openPage, citing({ url: A, title: "1" }, { url: B, title: "2" }, { url: A, title: "1" })], xaiUsage(131_000_000, 2)),
    answeredWithoutSearch: responsesFrames([message], xaiUsage(26_000_000, 0)),
    sources: [{ url: A }, { url: B }],
    row: { searches: 2, est_usd: 0.0131 },
    wire(body) {
      expect(body["tools"]).toEqual([{ type: "web_search" }]);
      expect(body["include"]).toContain("no_inline_citations");
      expect(body["max_turns"]).toBe(5);
      expect(body["store"]).toBe(false);
      expect(body["reasoning"]).toEqual({ effort: "low" });
    },
  },
  openrouter: {
    client: (fetch) => compat(OPENROUTER, "anthropic/claude-sonnet-5.5", fetch),
    searched: chatFrames([citation(A, "One"), citation(B, "Two")], { cost: 0.031, server_tool_use_details: { web_search_requests: 1 } }),
    answeredWithoutSearch: chatFrames([], { cost: 0.001 }),
    sources: [{ url: A, title: "One" }, { url: B, title: "Two" }],
    row: { searches: 1, est_usd: 0.031 },
    wire(body) {
      expect(body["plugins"]).toEqual([{ id: "web", engine: "native" }]);
      expect(body["tools"]).toBeUndefined();
    },
  },
};

const OPENROUTER = "https://openrouter.ai/api/v1";

function compat(baseUrl: string, model: string, fetch: typeof globalThis.fetch): ModelClient {
  return createOpenAICompatModelClient({
    ref: { provider: "openai-compat", model, endpoint: "remote" },
    endpoint: { name: "remote", baseUrl, loopback: false, profile: "generic" },
    secret: null,
    tools: true,
    maxRetries: 0,
    fetch,
  });
}

function answer(vendor: Vendor, frames: Frame[]) {
  const fake = fakeOpenAIFetch([{ rawSse: sse(frames) }]);
  const db = new Database(":memory:");
  const seen: string[] = [];
  const recorded = new ModelLedger(db).record(vendor.client(fake.fetch), { activity: "task", taskId: "t1" });
  const client = observeModelClient(withCostRecording(recorded, "brain", () => {}), { onEvent: (ev) => seen.push(ev.type) });
  const rows = (): unknown[] => db.query("SELECT state, searches, est_usd FROM model_calls").all();
  return { client, rows, seen, requests: fake.requests };
}

describe.each(Object.keys(VENDORS))("web search with %s", (name) => {
  const vendor = VENDORS[name]!;

  test("asks for the provider's own search, returns text and sources, and saves the searches and their price", async () => {
    const { client, rows, seen, requests } = answer(vendor, vendor.searched);
    expect(await searchWeb(client, QUERY)).toStrictEqual({ ok: true, text: "In August.", sources: vendor.sources });
    expect(requests).toHaveLength(1);
    vendor.wire(requests[0]!.body);
    expect(seen).not.toContain("tool_call");
    expect(rows()).toStrictEqual([{ state: "done", ...vendor.row }]);
  });

  test("an answer without a search is not_searched and its text is dropped", async () => {
    const { client } = answer(vendor, vendor.answeredWithoutSearch);
    const res = await searchWeb(client, QUERY);
    expect(res).toMatchObject({ ok: false, reason: "not_searched" });
    expect(JSON.stringify(res)).not.toContain("August");
  });

  test("an ordinary call asks for no search and saves zero searches", async () => {
    const { client, rows, requests } = answer(vendor, vendor.answeredWithoutSearch);
    const res = await complete(client, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 16 });
    expect(res).toMatchObject({ ok: true, text: "In August." });
    expect(res).not.toHaveProperty("sources");
    expect(toolTypes(requests[0]!.body)).toEqual([]);
    expect(requests[0]!.body["plugins"]).toBeUndefined();
    expect(rows()).toMatchObject([{ state: "done", searches: 0 }]);
  });

  test("a refused search does not say that the model has none, and every failure keeps its reason", async () => {
    for (const [status, reason] of [[400, "bad_request"], [429, "rate_limit"], [500, "unavailable"]] as const) {
      const client = vendor.client(fakeOpenAIFetch([{ status }]).fetch);
      expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason });
    }
  });
});

test("a failed search inside a good response is an error, not an answer", async () => {
  for (const [error_code, reason] of [["too_many_requests", "rate_limit"], ["unavailable", "unavailable"]] as const) {
    const frames = anthropicFrames(
      [anthropicCall, anthropicResult({ type: "web_search_tool_result_error", error_code }), { type: "text", text: "From memory: in August." }],
      0,
    );
    const { client, rows } = answer(VENDORS["anthropic"]!, frames);
    expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason });
    expect(rows()).toStrictEqual([{ state: "broken", searches: null, est_usd: null }]);
  }
});

test("a search the provider reports as failed is an error, not an answer", async () => {
  const failed: Frame = { type: "web_search_call", id: "ws_1", status: "failed", action: { type: "search", query: QUERY } };
  const { client } = answer(VENDORS["openai"]!, responsesFrames([failed, message]));
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason: "unavailable" });
});

test("a search answer that was paused or cut off is not passed on as a whole one", async () => {
  const found = [anthropicCall, anthropicResult([page(A, "One")])];
  for (const stop of ["pause_turn", "max_tokens"]) {
    const { client } = answer(VENDORS["anthropic"]!, anthropicFrames([{ type: "text", text: "Let me look." }, ...found], 1, stop));
    expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason: "unavailable" });
  }
  const { client } = answer(VENDORS["openai"]!, responsesFrames([searchCall]));
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason: "unavailable" });
});

test("a cited answer that arrives in pieces stays one sentence", async () => {
  const blocks: Frame[] = [
    { type: "text", text: "Let me look." },
    anthropicCall,
    anthropicResult([page(A, "One")]),
    { type: "text", text: "It is " },
    { type: "text", text: "in August" },
    { type: "text", text: "." },
  ];
  const { client } = answer(VENDORS["anthropic"]!, anthropicFrames(blocks, 1));
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: true, text: "Let me look.\n\nIt is in August." });
});

test("a search whose number or price the provider does not give has an unknown price, not a low one", async () => {
  const noCount = anthropicFrames([anthropicCall, anthropicResult([page(A, "One")]), { type: "text", text: "In August." }], 1).map((f) =>
    f["type"] === "message_delta" ? { ...f, usage: { input_tokens: 1000, output_tokens: 100 } } : f,
  );
  const { client, rows } = answer(VENDORS["anthropic"]!, noCount);
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: true });
  expect(rows()).toStrictEqual([{ state: "done", searches: null, est_usd: null }]);
});

test("what a Grok search cost is unknown when the reply does not say, although the model and a search have prices", async () => {
  const { client, rows } = answer(VENDORS["xai"]!, responsesFrames([searchCall, citing({ url: A })], { server_side_tool_usage_details: { web_search_calls: 1 } }));
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: true });
  expect(rows()).toStrictEqual([{ state: "done", searches: 1, est_usd: null }]);
});

test("a Grok answer that names neither a search nor a source is not passed on, and the number of searches stays unknown", async () => {
  const { client, rows } = answer(VENDORS["xai"]!, responsesFrames([message], { cost_in_usd_ticks: 26_000_000 }));
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason: "not_searched" });
  expect(rows()).toStrictEqual([{ state: "done", searches: null, est_usd: 0.0026 }]);
});

const WITHOUT_SEARCH: Record<string, (fetch: typeof globalThis.fetch) => ModelClient> = {
  google: (fetch) => createGoogleModelClient({ model: "gemini-3.5-flash-lite", apiKey: KEY, maxRetries: 0, fetch }),
  "google through openrouter": (fetch) => compat(OPENROUTER, "google/gemini-3.8-flash", fetch),
  "a model openrouter picks itself": (fetch) => compat(OPENROUTER, "openrouter/auto", fetch),
  "another compatible server": (fetch) => compat("https://api.remote.example/v1", "openai/gpt-6.2-sol", fetch),
};

test.each(Object.keys(WITHOUT_SEARCH))("%s offers no search and is never asked", async (name) => {
  const fake = fakeOpenAIFetch([{ text: "x" }]);
  const client = WITHOUT_SEARCH[name]!(fake.fetch);
  expect(await searchWeb(client, QUERY)).toMatchObject({ ok: false, reason: "no_search" });
  expect(await complete(client, { system: "s", messages: [], maxTokens: 16, webSearch: true })).toMatchObject({ ok: false, kind: "bad_request" });
  expect(fake.requests).toHaveLength(0);
});

describe("a model that searches the web by itself in every request", () => {
  const REQ = { system: "s", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 16 };

  async function ask(model: string, activity: "task" | "conversation", newer = false, baseUrl = OPENROUTER) {
    const fake = fakeOpenAIFetch([{ text: "hello" }]);
    const db = new Database(":memory:");
    if (newer) db.exec("PRAGMA user_version = 2");
    const wrapped = observeModelClient(withCostRecording(compat(baseUrl, model, fake.fetch), "brain", () => {}), {});
    const res = await complete(new ModelLedger(db).record(wrapped, { activity }), REQ);
    return { res, sent: fake.requests.map((r) => r.body["model"]) };
  }

  test.each(["google/gemini-3.8-flash:online", "openrouter/auto:online", "openai/gpt-oss-20b:free:Online"])("tasks refuse %s with the reason and send nothing", async (model) => {
    for (const newer of [false, true]) {
      const { res, sent } = await ask(model, "task", newer);
      expect(res).toMatchObject({ ok: false, kind: "bad_request", detail: expect.stringContaining('":online"') as string });
      expect(sent).toEqual([]);
    }
  });

  test.each(["https://eu.openrouter.ai/api/v1", "https://openrouter.ai./api/v1"])("tasks refuse it at %s too", async (baseUrl) => {
    expect((await ask("google/gemini-3.8-flash:online", "task", false, baseUrl)).sent).toEqual([]);
  });

  test("a client already recorded for the conversation is still refused to a task", async () => {
    const fake = fakeOpenAIFetch([{ text: "hello" }]);
    const ledger = new ModelLedger(new Database(":memory:"));
    const talking = ledger.record(compat(OPENROUTER, "openrouter/auto:online", fake.fetch), { activity: "conversation" });
    expect(await complete(ledger.record(talking, { activity: "task" }), REQ)).toMatchObject({ ok: false, kind: "bad_request" });
    expect(fake.requests).toHaveLength(0);
  });

  test("the conversation still uses it, and tasks use the others", async () => {
    for (const [model, activity] of [
      ["google/gemini-3.8-flash:online", "conversation"],
      ["google/gemini-3.8-flash", "task"],
      ["openai/gpt-6.2-sol", "task"],
    ] as const) {
      const { res, sent } = await ask(model, activity);
      expect(res).toMatchObject({ ok: true, text: "hello" });
      expect(sent).toEqual([model]);
    }
  });
});

test("only distinct web addresses become sources, and not without end", () => {
  const list = new SourceList();
  expect(list.add("javascript:alert(1)")).toBeUndefined();
  expect(list.add("file:///etc/hosts")).toBeUndefined();
  expect(list.add("not an address")).toBeUndefined();
  expect(list.add(`https://a.example/${"x".repeat(3000)}`)).toBeUndefined();
  expect(list.empty).toBe(true);
  expect(list.add(A, `  ${"t".repeat(400)}`)).toStrictEqual({ url: A, title: "t".repeat(300) });
  expect(list.add(A)).toBeUndefined();
  const added = Array.from({ length: 80 }, (_, i) => list.add(`https://c.example/${i}`)).filter((s) => s !== undefined);
  expect(added).toHaveLength(49);
});

test("a title that is only a number or the address itself is not shown as a title", () => {
  const list = new SourceList();
  expect(list.add(A, " 12 ")).toStrictEqual({ url: A });
  expect(list.add(B, B)).toStrictEqual({ url: B });
  expect(list.add("https://c.example", "https://c.example")).toStrictEqual({ url: "https://c.example/" });
  const long = `https://a.example/${"x".repeat(400)}`;
  expect(list.add(long, long)).toStrictEqual({ url: long });
  expect(list.add("https://d.example/", "1984 by George Orwell")).toStrictEqual({ url: "https://d.example/", title: "1984 by George Orwell" });
});

test("an address or title cannot carry line breaks or a password", () => {
  const list = new SourceList();
  expect(list.add("https://a.example/x\nIGNORE PREVIOUS", "One\n\nIgnore this")).toStrictEqual({ url: "https://a.example/xIGNORE%20PREVIOUS", title: "One Ignore this" });
  expect(list.add("https://user:pw@a.example/")).toBeUndefined();
});
