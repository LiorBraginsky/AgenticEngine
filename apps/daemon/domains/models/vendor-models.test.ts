import { beforeEach, expect, test } from "bun:test";
import { forgetResolved, modelSecretName } from "../secrets/index.js";
import { listVendorModels, type ListedModels } from "./vendor-models.js";

const KEY = ["not", "a", "real", "key"].join("-");
const withKey = { keychainGet: () => ({ ok: true as const, value: KEY }) };

beforeEach(() => {
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY", modelSecretName("xai")] as const) forgetResolved(name);
});

async function ask(provider: string, body: unknown, status = 200, headers: Record<string, string> = {}): Promise<{ reply: ListedModels; url: string; init: RequestInit | undefined }> {
  let url = "";
  let init: RequestInit | undefined;
  const reply = await listVendorModels(provider, {
    resolverOpts: withKey,
    fetch: async (u, i) => {
      url = u;
      init = i;
      return new Response(JSON.stringify(body), { status, headers });
    },
  });
  return { reply, url, init };
}

const idsOf = (r: ListedModels): string[] | string => (r.reachable ? r.models.map((m) => m.id) : r.reason);

test("Anthropic: the names, sizes and dates it gives, the price we know, and no model it is about to retire", async () => {
  const { reply, url, init } = await ask("anthropic", {
    data: [
      { id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-12-21T00:00:00Z", lifecycle: "active", max_input_tokens: 1_000_000, capabilities: { image_input: { supported: true } } },
      { id: "claude-next-7", display_name: "Claude Next 7", created_at: "soon", lifecycle: "active", max_input_tokens: 0, capabilities: 7 },
      { id: "claude-old-1", display_name: "Claude Old 1", lifecycle: "deprecated" },
      { id: "bad id" },
    ],
  });
  expect(reply).toStrictEqual({
    reachable: true,
    models: [
      { id: "claude-opus-5-6", name: "Claude Opus 5.6", free: false, created: Date.UTC(2026, 11, 21) / 1000, contextTokens: 1_000_000, images: true, inPrice: 4, outPrice: 20 },
      { id: "claude-next-7", name: "Claude Next 7", free: false },
    ],
  });
  expect(url).toBe("https://api.anthropic.com/v1/models?limit=1000");
  expect([new Headers(init?.headers).get("x-api-key"), init?.method, init?.body, init?.redirect]).toStrictEqual([KEY, undefined, undefined, "error"]);
});

test("OpenAI: only models that hold a conversation, and a dated copy only when the plain name is missing", async () => {
  const ids = [
    "gpt-6.3-astra", "gpt-6.3-astra-2026-12-01", "gpt-7-2027-01-05", "o9-mini", "ft:gpt-6-luna:my-search-team::abc", "chat-latest",
    "gpt-image-2.6-flare", "gpt-audio-1.5", "gpt-realtime-2.1", "gpt-live-1.2", "gpt-live-transcribe", "gpt-transcribe", "gpt-3.5-turbo-instruct", "text-embedding-3-large", "omni-moderation-latest", "tts-1",
  ];
  const { reply, url, init } = await ask("openai", { data: ids.map((id, i) => ({ id, created: 1_790_000_000 + i })) });
  expect(idsOf(reply)).toStrictEqual(["gpt-6.3-astra", "gpt-7-2027-01-05", "o9-mini", "ft:gpt-6-luna:my-search-team::abc", "chat-latest"]);
  expect(reply).toMatchObject({ models: [{ created: 1_790_000_000, inPrice: 8, outPrice: 40 }, { name: "gpt-7-2027-01-05" }, {}, {}, {}] });
  expect([url, new Headers(init?.headers).get("authorization")]).toStrictEqual(["https://api.openai.com/v1/models", `Bearer ${KEY}`]);
});

test("Gemini: only models that write text, and the key stays out of the address", async () => {
  const model = (id: string, methods: string[] = ["generateContent"]): unknown => ({ name: `models/${id}`, displayName: `Name of ${id}`, inputTokenLimit: 1000, supportedGenerationMethods: methods });
  const { reply, url, init } = await ask("google", {
    models: [model("gemini-9-flash"), model("gemini-9-flash-image"), model("gemini-9-tts"), model("gemini-9-live", ["bidiGenerateContent"]), model("gemini-embedding-9", ["embedContent"]), model("veo-9"),
      model("gemini-nano-banana-3"), model("gemini-omni-1.2-flash"), model("gemini-3.5-transcribe"), model("gemini-decision-2")],
  });
  expect(reply).toStrictEqual({ reachable: true, models: [{ id: "gemini-9-flash", name: "Name of gemini-9-flash", contextTokens: 1000, free: false }] });
  expect(url).not.toContain(KEY);
  expect(new Headers(init?.headers).get("x-goog-api-key")).toBe(KEY);
});

const GROK = { id: "grok-4.7", prompt_text_token_price: 30_000, completion_text_token_price: 90_000 };

test("xAI: the price in the reply, not the one we know; no picture model, none without a text price, none that can't take tools", async () => {
  const { reply, url, init } = await ask("xai", {
    data: [
      { ...GROK, created: 1_790_000_000, context_length: 500_000 },
      { id: "grok-4.3", prompt_text_token_price: 12_500, completion_text_token_price: 25_000, created: "soon", context_length: 0 },
      { ...GROK, id: "grok-imagine-image", image_price: 200_000_000 },
      { id: "grok-listen" },
      { ...GROK, id: "grok-embed", completion_text_token_price: 0 },
      { ...GROK, id: "grok-4.20-multi-agent" },
    ],
  });
  expect(reply).toStrictEqual({
    reachable: true,
    models: [
      { id: "grok-4.7", name: "grok-4.7", free: false, inPrice: 3, outPrice: 9, created: 1_790_000_000, contextTokens: 500_000 },
      { id: "grok-4.3", name: "grok-4.3", free: false, inPrice: 1.25, outPrice: 2.5 },
    ],
  });
  expect([url, new Headers(init?.headers).get("authorization"), init?.redirect]).toStrictEqual(["https://api.grok.com/v1/models", `Bearer ${KEY}`, "error"]);
});

test.each([
  ["true", { retention: "not_kept" }],
  ["false", { retention: "kept" }],
  ["yes", {}],
  [undefined, {}],
] as const)("xAI: the header that says %p about zero retention gives %p", async (value, said) => {
  const { reply } = await ask("xai", { data: [GROK] }, 200, value === undefined ? {} : { "x-zero-data-retention": value });
  expect(reply).toStrictEqual({ reachable: true, models: [{ id: "grok-4.7", name: "grok-4.7", free: false, inPrice: 3, outPrice: 9 }], ...said });
});

test("a service with no way to tell says nothing about what it keeps, whatever headers come", async () => {
  expect((await ask("openai", { data: [] }, 200, { "x-zero-data-retention": "true" })).reply).toStrictEqual({ reachable: true, models: [] });
});

test("no list: an unknown provider and a missing key send nothing, a refusal and a broken reply are reported", async () => {
  let asked = 0;
  const fetch = async (): Promise<Response> => {
    asked++;
    return new Response("{}");
  };
  expect(idsOf(await listVendorModels("nobody", { fetch, resolverOpts: withKey }))).toBe("unknown_provider");
  expect(idsOf(await listVendorModels("constructor", { fetch, resolverOpts: withKey }))).toBe("unknown_provider");
  expect(idsOf(await listVendorModels("google", { fetch, resolverOpts: { keychainGet: () => ({ ok: false, reason: "missing" }) } }))).toBe("no_key");
  expect(asked).toBe(0);
  expect(idsOf((await ask("openai", { error: "no" }, 401)).reply)).toBe("unreachable");
  for (const provider of ["anthropic", "openai", "google", "xai"]) expect(idsOf((await ask(provider, { data: 7, models: null })).reply)).toBe("bad_reply");
  expect(idsOf((await ask("openai", null)).reply)).toBe("bad_reply");
});

test("one entry that makes no sense does not cost the rest of the list", async () => {
  expect(idsOf((await ask("anthropic", { data: [{ display_name: "no id" }, null, { id: "claude-opus-5-6" }] })).reply)).toStrictEqual(["claude-opus-5-6"]);
  expect(idsOf((await ask("openai", { data: [null, { id: 7 }, { id: "gpt-6.2-sol" }] })).reply)).toStrictEqual(["gpt-6.2-sol"]);
  expect(idsOf((await ask("google", { models: [7, { name: 7 }, { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] })).reply)).toStrictEqual(["gemini-3.8-flash"]);
});
