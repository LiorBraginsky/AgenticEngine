import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { _resetMemo, type ResolveOpts } from "../../secrets/index.js";
import { complete } from "../complete.js";
import type { ModelClient, ModelRequest } from "../types.js";
import { createAnthropicModelClient } from "./anthropic.js";
import { createGoogleModelClient } from "./google.js";
import { createOpenAICompatModelClient } from "./openai-compat.js";
import { createOpenAIModelClient } from "./openai.js";
import { createXaiModelClient } from "./xai.js";

const REQ: ModelRequest = { system: "s", messages: [{ role: "user", content: "hello" }], maxTokens: 16 };

interface Wire {
  model: string;
  maxRetries: number;
  resolverOpts: ResolveOpts;
  fetch: typeof globalThis.fetch;
}
const CLIENTS: ReadonlyArray<readonly [string, (wire: Wire) => ModelClient]> = [
  ["anthropic", createAnthropicModelClient],
  ["openai", createOpenAIModelClient],
  ["google", createGoogleModelClient],
  ["xai", (w) => createXaiModelClient({ ...w, model: "grok-4.7" })],
  ["openai-compat", (w) => createOpenAICompatModelClient({
    ...w,
    ref: { provider: "openai-compat", model: "m", endpoint: "deepseek" },
    endpoint: { name: "deepseek", baseUrl: "https://api.deepseek.example/v1", loopback: false, profile: "generic" },
    secret: "COMPAT_DEEPSEEK_API_KEY",
    tools: false,
  })],
];

let quiet: Array<{ mockRestore(): void }>;
beforeEach(() => {
  _resetMemo();
  quiet = (["log", "error"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  for (const s of quiet) s.mockRestore();
});

function setup(create: (wire: Wire) => ModelClient, status: number) {
  const keychain = { value: "key-one", reads: 0 };
  const sent: string[] = [];
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const h = (input instanceof Request ? input : new Request(String(input), init)).headers;
    sent.push((h.get("x-api-key") ?? h.get("x-goog-api-key") ?? h.get("authorization") ?? "none").replace("Bearer ", ""));
    return Response.json({ error: { message: "no" } }, { status });
  }) as typeof globalThis.fetch;
  const client = create({ model: "m", maxRetries: 0, fetch, resolverOpts: { keychainGet: () => (keychain.reads++, { ok: true, value: keychain.value }) } });
  return { client, keychain, sent };
}

describe.each(CLIENTS)("%s", (_name, create) => {
  test("a key the provider refused is read again, so one replaced outside the daemon works on the next request", async () => {
    const { client, keychain, sent } = setup(create, 401);
    expect(await complete(client, REQ)).toMatchObject({ ok: false, kind: "auth" });
    keychain.value = "key-two";
    await complete(client, REQ);
    expect(sent).toEqual(["key-one", "key-two"]);
  });

  test("any other failure leaves the key alone: the Keychain is read once", async () => {
    const { client, keychain, sent } = setup(create, 500);
    await complete(client, REQ);
    await complete(client, REQ);
    expect(sent).toEqual(["key-one", "key-one"]);
    expect(keychain.reads).toBe(1);
  });
});
