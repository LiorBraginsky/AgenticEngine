import { test, expect, afterEach, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleSettingsHttp, type SettingsHttpDeps } from "./http-routes.js";
import { SettingsStore } from "./store.js";
import type { SettingsView } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { createSecretStore, forgetResolved, KEYCHAIN_SERVICE, modelSecretName, testKeychain, type ApiKeyName } from "../secrets/index.js";
import type { SetResult } from "../secrets/index.js";

const SECRET = "sk-ant-test-0123456789abcdef";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(writer?: (n: ApiKeyName, v: string) => Promise<SetResult>) {
  const d = mkdtempSync(join(tmpdir(), "key-entry-"));
  dirs.push(d);
  const stored = new Map<string, string>();
  const tokenStore = new TokenStore(d);
  const settings = new SettingsStore(d);
  const deps: SettingsHttpDeps = {
    settings,
    tokenStore,
    keyStatus: (n) => (stored.has(n) ? "present" : "missing"),
    bootLayer: { applied: [], overriddenByEnv: [] },
    appliedSettings: () => settings.get(),
    env: {},
    setKey:
      writer ??
      ((n, v) => {
        stored.set(n, v);
        return Promise.resolve({ ok: true });
      }),
  };
  const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${tokenStore.token()}` }) =>
    handleSettingsHttp(
      new Request("http://127.0.0.1:7777/settings/key", {
        method: "POST",
        headers: { host: "127.0.0.1:7777", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      7777,
      deps,
    );
  return { deps, stored, post, token: tokenStore.token() };
}

test("the subscription is coming soon, but someone who signed in before can still choose it", async () => {
  const { deps, token } = setup();
  const soon = async (signedIn: boolean): Promise<boolean | undefined> => {
    const req = new Request("http://127.0.0.1:7777/settings", { headers: { host: "127.0.0.1:7777", authorization: `Bearer ${token}` } });
    const res = await handleSettingsHttp(req, 7777, { ...deps, signedIn: () => signedIn });
    const view = (await res.json()) as { catalog: { providers: { connection: string; comingSoon?: boolean }[] } };
    return view.catalog.providers.find((p) => p.connection === "sign-in")?.comingSoon;
  };
  expect(await soon(false)).toBe(true);
  expect(await soon(true)).toBe(false);
});

test("stores the key under the provider's account and reports it present, without echoing it", async () => {
  const { post, stored } = setup();
  const res = await post({ provider: "openai", value: SECRET });
  expect(res.status).toBe(200);
  expect(stored.get("OPENAI_API_KEY")).toBe(SECRET);
  const text = await res.text();
  expect(text).not.toContain(SECRET);
  const body = JSON.parse(text) as { keyEntry: boolean; status: { keys: { name: string; state: string }[] } };
  expect(body.keyEntry).toBe(true);
  expect(body.status.keys.find((k) => k.name === "OPENAI_API_KEY")?.state).toBe("present");
});

test("the key of an own server is stored under its name and address, only for a server in settings and only for the address the request names", async () => {
  const { post, stored, deps } = setup();
  expect((await post({ provider: "compat:deep-seek", value: SECRET })).status).toBe(400);
  const settingsWithEndpoint = () =>
    deps.settings.save({ endpoints: { "deep-seek": { baseUrl: "https://api.deepseek.com/v1", profile: "generic" } } }).ok;
  const s = settingsWithEndpoint();
  expect(s).toBe(true);
  const send = async (address?: string) => {
    const res = await post({ provider: "compat:deep-seek", value: SECRET, ...(address === undefined ? {} : { address }) });
    return [res.status, ((await res.json()) as { error?: string }).error];
  };
  expect(await send()).toEqual([400, "bad_body"]);
  for (const other of ["https://old.example/v1", "http://api.deepseek.com/v1", "https://api.deepseek.com:8443/v1", "not an address", ""]) expect(await send(other)).toEqual([409, "address_changed"]);
  expect(stored.size).toBe(0);
  expect(await send("https://api.deepseek.com/v1")).toStrictEqual([200, undefined]);
  expect([...stored.keys()]).toEqual(["COMPAT_DEEP_SEEK_A34E2A4708ED1C61_API_KEY"]);
});

test("a key for Grok lands in the Keychain under its own account, and its row says that the data condition can be changed", async () => {
  const account = modelSecretName("xai");
  const { post } = setup((n, v) => createSecretStore().set(n, v));
  const res = await post({ provider: "model:xai", value: SECRET });
  try {
    expect(testKeychain()?.get(KEYCHAIN_SERVICE, "MODEL_XAI_API_KEY")).toEqual({ ok: true, value: SECRET });
  } finally {
    await testKeychain()?.delete(KEYCHAIN_SERVICE, account);
    forgetResolved(account);
  }
  expect(res.status).toBe(200);
  const view = (await res.json()) as SettingsView;
  expect(view.status.keys).toContainEqual(expect.objectContaining({ name: account, provider: "model:xai", label: "Grok" }));
  expect(view.catalog.providers.filter((p) => p.dataCondition !== undefined)).toEqual([
    expect.objectContaining({ vendor: "xai", name: "Grok", keyProvider: "model:xai", connection: "api-key", dataCondition: { company: "xAI", setting: "Zero Data Retention", keptDays: 30, changeIn: "xAI Console", changeAt: "https://console.x.ai/team/default/settings/team" } }),
  ]);
});

test("no token → 401 and nothing is written; a foreign Origin → 403", async () => {
  const { post, stored, token } = setup();
  expect((await post({ provider: "openai", value: SECRET }, {})).status).toBe(401);
  expect((await post({ provider: "openai", value: SECRET }, { authorization: `Bearer ${token}`, origin: "http://evil.example" })).status).toBe(403);
  expect(stored.size).toBe(0);
});

test("bad bodies are refused: unknown provider, missing fields, non-JSON", async () => {
  const { post, stored } = setup();
  expect((await post({ provider: "acme", value: SECRET })).status).toBe(400);
  expect((await post({ provider: "openai" })).status).toBe(400);
  expect((await post("{")).status).toBe(400);
  expect((await post({ value: SECRET })).status).toBe(400);
  expect(stored.size).toBe(0);
});

test("a failed write → 422 with a fixed message; the value is in no log line and no reply", async () => {
  const logs: string[] = [];
  const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) =>
    spyOn(console, m).mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    }),
  );
  try {
    const { post } = setup(() => Promise.resolve({ ok: false, detail: "write not confirmed by read-back" }));
    const res = await post({ provider: "anthropic", value: SECRET });
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(text).toContain("Keychain did not accept");
    expect(text).not.toContain(SECRET);
    const ok = setup();
    await ok.post({ provider: "google", value: SECRET });
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) expect(l).not.toContain(SECRET);
  } finally {
    for (const s of spies) s.mockRestore();
  }
});

test("without a Keychain writer (not macOS) the route is off: 404, keyEntry false", async () => {
  const s = setup();
  delete s.deps.setKey;
  expect((await s.post({ provider: "openai", value: SECRET })).status).toBe(404);
  const get = await handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings", { headers: { host: "127.0.0.1:7777", authorization: `Bearer ${s.token}` } }),
    7777,
    s.deps,
  );
  expect(((await get.json()) as { keyEntry: boolean }).keyEntry).toBe(false);
});

test("GET on /settings/key → 405", async () => {
  const s = setup();
  const res = await handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings/key", { headers: { host: "127.0.0.1:7777", authorization: `Bearer ${s.token}` } }),
    7777,
    s.deps,
  );
  expect(res.status).toBe(405);
});

test("a chunked body over 64 KB without Content-Length → 413", async () => {
  const { deps, token } = setup();
  const big = new TextEncoder().encode(JSON.stringify({ provider: "openai", value: "x".repeat(70_000) }));
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < big.length; i += 8192) c.enqueue(big.slice(i, i + 8192));
      c.close();
    },
  });
  const res = await handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings/key", {
      method: "POST",
      headers: { host: "127.0.0.1:7777", authorization: `Bearer ${token}` },
      body,
    }),
    7777,
    deps,
  );
  expect(res.status).toBe(413);
});

test("concurrent writes run one at a time", async () => {
  let active = 0;
  let maxActive = 0;
  const { post } = setup(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return { ok: true };
  });
  const rs = await Promise.all([post({ provider: "openai", value: SECRET }), post({ provider: "google", value: SECRET })]);
  expect(rs.map((r) => r.status)).toEqual([200, 200]);
  expect(maxActive).toBe(1);
});
