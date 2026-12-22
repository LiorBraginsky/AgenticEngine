/**
 * role-client: a role's config picks the vendor adapter (Phase 2 S2d adds Google).
 * The REAL adapter stack runs; only the network is faked.
 */
import { test, expect, beforeEach, spyOn } from "bun:test";
import { createRoleBaseClient, roleCredential } from "./role-client.js";
import { complete } from "./complete.js";
import { fakeGoogleFetch } from "./testing/fake-google-fetch.js";
import { fakeOpenAIResponsesFetch } from "./testing/fake-openai-responses-fetch.js";
import { _resetMemo } from "../secrets/index.js";

beforeEach(() => _resetMemo());

const GOOGLE_ENV = { AGENTIC_MODEL_BRAIN: "google:gemini-3.8-flash" };

test("AGENTIC_MODEL_BRAIN=google:<model> builds the Gemini adapter and calls that model", async () => {
  const fake = fakeGoogleFetch([{ text: "hi from gemini" }]);
  const c = createRoleBaseClient("brain", { env: GOOGLE_ENV, apiKey: "AIza-test-key", fetch: fake.fetch, maxRetries: 0 });
  expect(c.ref).toEqual({ provider: "google", model: "gemini-3.8-flash" });
  const res = await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 });
  expect(res).toMatchObject({ ok: true, text: "hi from gemini" });
  expect(fake.requests[0]!.url).toContain("/models/gemini-3.8-flash:streamGenerateContent");
});

test("a Google role's credential is the GOOGLE_API_KEY Keychain item", () => {
  const seen: string[] = [];
  const cred = roleCredential("brain", GOOGLE_ENV, {
    keychainGet: (_s, account) => {
      seen.push(account);
      return account === "GOOGLE_API_KEY" ? { ok: true, value: "AIza-test-key" } : { ok: false, reason: "missing" };
    },
  });
  expect(cred).toEqual({ ok: true, apiKey: "AIza-test-key" });
  expect(seen).toEqual(["GOOGLE_API_KEY"]);
});

// Lior 2026-12-09: a broken local-model config must fail, never send prompts to the cloud.
test("a broken role config fails every call with the config error and sends nothing", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const env = { AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama", AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://localhost:11434/v1" };
    const fake = fakeGoogleFetch([{ text: "never" }]);
    const c = createRoleBaseClient("brain", { env, apiKey: "sk-ant-test-x", fetch: fake.fetch, maxRetries: 0 });
    const res = await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 });
    expect(res).toMatchObject({ ok: false, kind: "bad_request" });
    expect(res.ok ? "" : res.detail).toContain("AGENTIC_PROVIDER_OLLAMA_BASE_URL");
    expect(fake.requests).toHaveLength(0);
    expect(roleCredential("brain", env)).toMatchObject({ ok: false });
  } finally {
    err.mockRestore();
  }
});

test("AGENTIC_MODEL_BRAIN=openai:<model> builds the OpenAI Responses adapter and calls that model", async () => {
  const fake = fakeOpenAIResponsesFetch([{ text: "hi from openai" }]);
  const c = createRoleBaseClient("brain", { env: { AGENTIC_MODEL_BRAIN: "openai:gpt-6-luna" }, apiKey: "sk-test-openai", fetch: fake.fetch, maxRetries: 0 });
  expect(c.ref).toEqual({ provider: "openai", model: "gpt-6-luna" });
  const res = await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 });
  expect(res).toMatchObject({ ok: true, text: "hi from openai" });
  expect(fake.requests[0]!.url).toBe("https://api.openai.com/v1/responses");
  expect(fake.requests[0]!.body["model"]).toBe("gpt-6-luna");
});

const CHATGPT_ENV = { AGENTIC_MODEL_BRAIN: "chatgpt:gpt-6.2-sol" };

test("AGENTIC_MODEL_BRAIN=chatgpt:<model> builds the plan-usage adapter with the sign-in token", async () => {
  const fake = fakeOpenAIResponsesFetch([{ text: "hi from the plan" }]);
  const c = createRoleBaseClient("brain", {
    env: CHATGPT_ENV,
    fetch: fake.fetch,
    chatgptToken: () => Promise.resolve({ ok: true, token: "oauth-test" }),
  });
  expect(c.ref).toEqual({ provider: "chatgpt", model: "gpt-6.2-sol" });
  const res = await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 });
  expect(res).toMatchObject({ ok: true, text: "hi from the plan" });
  expect(fake.requests[0]!.headers.get("authorization")).toBe("Bearer oauth-test");
  expect(fake.requests[0]!.body["max_output_tokens"]).toBeUndefined();
});

test("a ChatGPT role's credential is the sign-in record's presence: never an apiKey, never memoized", () => {
  const record = Buffer.from(
    JSON.stringify({ issuedClientId: "oaiapp_t", sub: "u", scopes: [], access: "SECRET-ACCESS", accessExpiresAt: 1, refresh: "SECRET-REFRESH", savedAt: 1 }),
  ).toString("base64url");
  const gen = "0123456789abcdef";
  const items: Record<string, string> = { CHATGPT_OAUTH: `v1.${gen}.a.1`, CHATGPT_OAUTH_a0: `${gen}.${record}` };
  let reads = 0;
  const opts = {
    keychainGet: (_s: string, account: string) => {
      reads++;
      const v = items[account];
      return v !== undefined ? ({ ok: true, value: v } as const) : ({ ok: false, reason: "missing" } as const);
    },
  };
  const a = roleCredential("brain", CHATGPT_ENV, opts);
  const b = roleCredential("brain", CHATGPT_ENV, opts);
  expect(a).toEqual({ ok: true });
  expect(b).toEqual({ ok: true });
  expect(JSON.stringify(a)).not.toContain("SECRET");
  expect(reads).toBe(4); // header + chunk, read each time: the record rotates, so it is never memoized
});

test("a ChatGPT sign-in the Keychain refuses to read is not reported as signed out", () => {
  const cred = roleCredential("brain", CHATGPT_ENV, { keychainGet: () => ({ ok: false, reason: "acl_denied" }) });
  expect(cred).toEqual({ ok: false, fixHint: expect.stringContaining("Keychain Access") });
});

test("a ChatGPT role without a sign-in names the sign-in command", () => {
  const cred = roleCredential("brain", CHATGPT_ENV, { keychainGet: () => ({ ok: false, reason: "missing" }) });
  expect(cred).toEqual({ ok: false, fixHint: expect.stringContaining("chatgpt-sign-in") });
});

test("the key a role resolves never reaches the console, from the credential check or from a call", async () => {
  const key = ["role", "key", "x".repeat(24)].join("-");
  const resolverOpts = { keychainGet: () => ({ ok: true, value: key }) as const };
  const logged: string[] = [];
  const spies = (["log", "info", "debug", "warn", "error", "trace"] as const).map((m) =>
    spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(Bun.inspect(args))),
  );
  try {
    expect(roleCredential("brain", GOOGLE_ENV, resolverOpts)).toEqual({ ok: true, apiKey: key });
    const c = createRoleBaseClient("brain", { env: GOOGLE_ENV, resolverOpts, fetch: fakeGoogleFetch([{ text: "hi" }]).fetch, maxRetries: 0 });
    expect((await complete(c, { system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 64 })).ok).toBe(true);
  } finally {
    for (const s of spies) s.mockRestore();
  }
  expect(logged.join("\n")).not.toContain(key);
});
