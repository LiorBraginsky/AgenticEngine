import { expect, test } from "bun:test";
import { forgetResolved, modelSecretName } from "../secrets/index.js";
import { listProviderModels, listRemoteModels, remoteServer } from "./remote-models.js";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

test("only a server the catalogue names over https is asked, for its tool-calling models, without a key", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const r = await listRemoteModels("openrouter", async (url, init) => {
    seen.push({ url, ...(init ? { init } : {}) });
    return json({
      data: [
        { id: "a/one", name: "One", pricing: { prompt: "0", completion: "0" } },
        { id: "b/two", pricing: { prompt: "0.000001", completion: "0.000002" } },
        { id: "b/two", name: "dup" },
        { id: "bad id with spaces" },
      ],
    });
  });
  expect(r).toEqual({ reachable: true, models: [{ id: "a/one", name: "One", free: true, inPrice: 0, outPrice: 0 }, { id: "b/two", name: "b/two", free: false, inPrice: 1, outPrice: 2 }] });
  expect(seen[0]!.url).toBe("https://openrouter.ai/api/v1/models?supported_parameters=tools");
  expect(new Headers(seen[0]!.init?.headers).get("authorization")).toBeNull();
  expect(seen[0]!.init?.redirect).toBe("error");
});

test("any other name is refused without a request; a broken reply is reported", async () => {
  let asked = 0;
  const count = async (): Promise<Response> => {
    asked++;
    return json({});
  };
  expect(remoteServer("ollama")).toBeUndefined();
  expect(await listRemoteModels("custom", count)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(await listRemoteModels("http://evil.example", count)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(asked).toBe(0);
  expect(await listRemoteModels("openrouter", async () => json({ data: "x" }))).toEqual({ reachable: false, reason: "bad_reply" });
  expect(await listRemoteModels("openrouter", async () => json({}, 500))).toEqual({ reachable: false, reason: "unreachable" });
});

test("what the list needs to be searched and filtered comes along; a model that can't chat live is left out", async () => {
  const r = await listRemoteModels("openrouter", async () =>
    json({
      data: [
        { id: "a/big", name: "Lab A: Big: the second", pricing: { prompt: "0.000002", completion: "0.00001" }, context_length: 1_000_000, created: 1_790_000_000, architecture: { input_modalities: ["text", "image"] }, endpoints: ["/api/v1/chat/completions", "/api/v1/responses"] },
        { id: "a/big:batch", name: "Lab A: Big (batch)", endpoints: ["/api/v1/batches"] },
        { id: "a/auto", name: "Auto", pricing: { prompt: "-1", completion: "-1" }, context_length: null, architecture: { input_modalities: ["text"] }, endpoints: [] },
        { id: "a/odd", name: "Odd", context_length: "many", created: "today", architecture: 7, endpoints: "none" },
      ],
    }),
  );
  expect(r).toEqual({
    reachable: true,
    models: [
      { id: "a/big", name: "Big: the second", maker: "Lab A", free: false, inPrice: 2, outPrice: 10, contextTokens: 1_000_000, created: 1_790_000_000, images: true },
      { id: "a/auto", name: "Auto", free: false },
      { id: "a/odd", name: "Odd", free: false },
    ],
  });
});

test("a provider's own list keeps the names we gave its models and what it says about keeping requests, and a stranger is refused", async () => {
  const key = { keychainGet: () => ({ ok: true as const, value: ["not", "a", "real", "key"].join("-") }) };
  forgetResolved("OPENAI_API_KEY");
  const listed = await listProviderModels("openai", async () => json({ data: [{ id: "gpt-6.2-sol" }, { id: "gpt-99" }] }), key);
  forgetResolved("OPENAI_API_KEY");
  expect(listed).toStrictEqual({ reachable: true, models: [{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", free: false, inPrice: 2, outPrice: 10 }, { id: "gpt-99", name: "gpt-99", free: false }] });
  const own = await listProviderModels("xai", async () => new Response(JSON.stringify({ data: [{ id: "grok-4.7", prompt_text_token_price: 20_000, completion_text_token_price: 60_000 }] }), { headers: { "x-zero-data-retention": "false" } }), key);
  forgetResolved(modelSecretName("xai"));
  expect(own).toStrictEqual({ reachable: true, models: [{ id: "grok-4.7", name: "Grok 4.7", free: false, inPrice: 2, outPrice: 6 }], retention: "kept" });
  expect(await listProviderModels("nobody", async () => json({}))).toEqual({ reachable: false, reason: "unknown_provider" });
});
