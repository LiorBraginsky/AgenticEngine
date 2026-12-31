import { expect, test } from "bun:test";
import { DEFAULT_ROLE_MODELS, endpointBaseUrlVar, parseBaseUrl, roleTarget, SUPPORTED_PROVIDERS, withCostRecording, type ModelClient } from "../models/index.js";
import { compatSecretName, secretNameForProvider } from "../secrets/index.js";
import { aiName, localServerLabel, namesOf, PROVIDERS } from "./catalog.js";

test("a choice that has no sign-in button yet is marked as coming soon", () => {
  const signIn = PROVIDERS.filter((p) => p.connection === "sign-in").map((p) => [p.vendor, p.comingSoon]);
  expect(signIn).toEqual([["chatgpt", true]]);
  expect(PROVIDERS.filter((p) => p.comingSoon).map((p) => p.vendor)).toEqual(["chatgpt"]);
});

test("every catalogue vendor is one the model layer can build, and vice versa", () => {
  const vendors = [...new Set(PROVIDERS.map((p) => p.vendor))].sort();
  expect(vendors).toEqual([...SUPPORTED_PROVIDERS].sort());
});

test("every key provider has its own key name, and the key route's provider argument resolves to a Keychain account", () => {
  const keyed = PROVIDERS.filter((p) => p.connection === "api-key");
  expect(new Set(keyed.map((p) => p.keyProvider)).size).toBe(keyed.length);
  for (const p of keyed) expect(secretNameForProvider(p.keyProvider ?? "").ok).toBe(true);
});

test("a provider reached through a named server: remote https, its own key, and every suggested model runs with tools", () => {
  const through = PROVIDERS.filter((p) => p.endpoint !== undefined);
  expect(through.map((p) => p.endpoint?.name)).toEqual(["openrouter"]);
  for (const p of through) {
    const ep = p.endpoint!;
    expect(parseBaseUrl(ep.baseUrl)).toEqual({ ok: true, value: { url: ep.baseUrl, loopback: false } });
    expect(p.keyProvider).toBe(`compat:${ep.name}`);
    expect(p.suggestedModels.length).toBeGreaterThan(0);
    for (const model of p.suggestedModels) {
      const t = roleTarget("brain", { AGENTIC_MODEL_BRAIN: `${p.vendor}:${model}@${ep.name}`, [endpointBaseUrlVar(ep.name)]: ep.baseUrl });
      expect(t.configError).toBeUndefined();
      expect(t).toMatchObject({ ref: { provider: "openai-compat", model, endpoint: ep.name }, secret: compatSecretName(ep.name), tools: true });
      expect(t.endpoint).toMatchObject({ baseUrl: ep.baseUrl, loopback: false, profile: ep.profile });
    }
  }
});

test("every provider but the local one carries a mark, and each mark is plain path data", () => {
  for (const p of PROVIDERS) {
    if (p.connection === "local") expect(p.logo).toBeUndefined();
    else expect(p.logo).toMatch(/^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/);
  }
});

test("the local servers are on this Mac and their names are free endpoint names", async () => {
  const { LOCAL_SERVERS } = await import("./catalog.js");
  for (const s of LOCAL_SERVERS) {
    expect(new URL(s.baseUrl).hostname).toBe("127.0.0.1");
    expect(s.name).toMatch(/^[a-z0-9-]+$/);
  }
  expect(LOCAL_SERVERS.map((s) => s.name)).toContain("ollama");
});

test("Engine's own models are pinned files with a size, a SHA-256 and a licence", async () => {
  const { ENGINE_MODELS, ENGINE_SERVER } = await import("./catalog.js");
  expect(new URL(ENGINE_SERVER.baseUrl).hostname).toBe("127.0.0.1");
  for (const m of ENGINE_MODELS) {
    expect(m.file.endsWith(".gguf")).toBe(true);
    expect(m.url.startsWith("https://huggingface.co/")).toBe(true);
    expect(m.url.endsWith(`/resolve/main/${m.file}`)).toBe(true);
    expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(m.bytes).toBeGreaterThan(1e9);
    expect(m.licence.length).toBeGreaterThan(0);
  }
});

test("a local server is named as in Settings; Engine's own has no name of its own", () => {
  expect(["ollama", "lmstudio", "my-server", "engine"].map(localServerLabel)).toStrictEqual(["Ollama", "LM Studio", "my-server", undefined]);
});

test("the default brain is its provider's first suggestion, so picking that one keeps the default", () => {
  const { provider, model } = DEFAULT_ROLE_MODELS.brain;
  expect(PROVIDERS.find((p) => p.vendor === provider)?.suggestedModels[0]).toBe(model);
});

test("every suggested model a key provider offers has a name to show", () => {
  for (const p of PROVIDERS.filter((e) => e.connection === "api-key")) expect(Object.keys(p.modelNames ?? {}).sort()).toEqual([...p.suggestedModels].sort());
});

test("the first key provider without a server of its own is the default brain's, as the list of my models assumes", () => {
  expect(PROVIDERS.find((p) => p.connection === "api-key" && p.endpoint === undefined)?.vendor).toBe(DEFAULT_ROLE_MODELS.brain.provider);
});

test("every model we suggest from a service with a price list of its own has a price", async () => {
  const unpriced: string[] = [];
  const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const p of PROVIDERS.filter((e) => e.connection === "api-key" && e.endpoint === undefined)) {
    for (const model of p.suggestedModels) {
      const client: ModelClient = {
        ref: { provider: p.vendor, model },
        capabilities: { tools: true, streaming: true, promptCaching: false },
        async *stream() {
          yield { type: "done", stopReason: "end", usage };
        },
      };
      const priced = withCostRecording(client, "brain", (r) => (r.estUsd === null ? unpriced.push(model) : undefined));
      await Array.fromAsync(priced.stream({ system: "", messages: [], maxTokens: 1 }));
    }
  }
  expect(unpriced).toStrictEqual([]);
});

test("an AI is named with the service that runs it", () => {
  expect([
    { provider: "anthropic", model: "claude-sonnet-5-5" },
    { provider: "google", model: "gemini-new" },
    { provider: "chatgpt", model: "gpt-6.2-sol" },
    { provider: "openai-compat", model: "a/b", endpoint: "openrouter" },
    { provider: "openai-compat", model: "m", endpoint: "studio" },
    { provider: "openai-compat", model: "m" },
  ].map(aiName)).toStrictEqual(["Claude Sonnet 5.5 from Anthropic", "gemini-new from Gemini", "gpt-6.2-sol from ChatGPT", "a/b from OpenRouter", "m from studio", "m"]);
});

test("an AI has the name the person sees in My models, and its service apart; one on this Mac has no service", () => {
  const own = [{ ref: "anthropic:claude-sonnet-5-5", name: "My Claude" }];
  expect(namesOf("anthropic:claude-sonnet-5-5", own)).toStrictEqual({ name: "My Claude", service: "Anthropic" });
  expect(namesOf("anthropic:claude-sonnet-5-5")).toStrictEqual({ name: "Claude Sonnet 5.5", service: "Anthropic" });
  expect(namesOf("openai-compat:m@engine").service).toBeNull();
  expect(namesOf("gone:m")).toStrictEqual({ name: "gone:m", service: null });
});
