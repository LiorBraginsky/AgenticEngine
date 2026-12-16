/**
 * Every place that learns a secret tells the log guard about it. Each test prints the value in
 * a position no shape pattern covers ("value is <secret>"), so only the registration removes it.
 * Values are built at run time: no key-shaped literal sits in the repository.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _clearRegisteredSecrets, redact, REDACTED } from "./log-guard.js";
import { TokenStore } from "../domains/memory/token-store.js";
import { _resetMemo, resolveAnthropicKey } from "../domains/secrets/cloud-secrets.js";
import { handleSettingsHttp } from "../domains/settings/http-routes.js";
import { SettingsStore } from "../domains/settings/store.js";
import { createChatGPTTokenSource } from "../domains/models/chatgpt-auth/token-source.js";
import { encodeRecord } from "../domains/models/chatgpt-auth/record.js";
import { chatgptLockPath } from "../domains/models/chatgpt-auth/file-lock.js";
import { ConnectorOAuthProvider } from "../domains/connectors/oauth.js";
import { createMemoryConnectorSecrets, oauthAccount } from "../domains/connectors/secrets.js";

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "guard-wiring-"));
  dirs.push(d);
  return d;
};
/** Letters and digits, no shape a pattern knows: plain words joined with a counter. */
let n = 0;
const plain = (label: string): string => `${label}Zq${++n}mKpXvBnLwTrYhG7dS4`;
const hidden = (value: string): void => {
  expect(redact(`value is ${value} here`)).toBe(`value is ${REDACTED} here`);
};
const shown = (value: string): void => {
  expect(redact(`value is ${value} here`)).toContain(value);
};

afterEach(() => {
  _clearRegisteredSecrets();
  _resetMemo();
  delete process.env.AGENTIC_ENV;
  delete process.env.ANTHROPIC_API_KEY;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("the per-install token is registered when it is minted and when it is read back", () => {
  const d = tmp();
  const minted = new TokenStore(d).token();
  hidden(minted);
  _clearRegisteredSecrets();
  shown(minted);
  expect(new TokenStore(d).token()).toBe(minted);
  hidden(minted);
});

test("an API key resolved from the Keychain is registered", () => {
  const key = plain("keychain");
  shown(key);
  expect(resolveAnthropicKey({ keychainGet: () => ({ ok: true, value: key }) }).ok).toBe(true);
  hidden(key);
});

test("an API key resolved from the dev .env fallback is registered", () => {
  const key = plain("dotenv");
  process.env.AGENTIC_ENV = "dev";
  process.env.ANTHROPIC_API_KEY = key;
  expect(resolveAnthropicKey({ keychainGet: () => ({ ok: false, reason: "missing" }) }).ok).toBe(true);
  hidden(key);
});

test("a key stored through POST /settings/key is registered", async () => {
  const d = tmp();
  const tokenStore = new TokenStore(d);
  const settings = new SettingsStore(d);
  const key = plain("typed");
  const res = await handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings/key", {
      method: "POST",
      headers: { host: "127.0.0.1:7777", authorization: `Bearer ${tokenStore.token()}` },
      body: JSON.stringify({ provider: "openai", value: key }),
    }),
    7777,
    {
      settings,
      tokenStore,
      keyStatus: () => "present",
      bootLayer: { applied: [], overriddenByEnv: [] },
      appliedSettings: () => settings.get(),
      env: {},
      setKey: () => Promise.resolve({ ok: true }),
    },
  );
  expect(res?.status).toBe(200);
  hidden(key);
});

test("ChatGPT access and refresh tokens are registered when they are used", async () => {
  const access = plain("access");
  const refresh = plain("refresh");
  const now = 1_800_000_000_000;
  const value = encodeRecord({
    issuedClientId: "oaiapp_test",
    sub: "user-1",
    scopes: ["openid"],
    access,
    accessExpiresAt: now + 3_600_000,
    refresh,
    savedAt: now,
  });
  const src = createChatGPTTokenSource({
    item: { read: () => ({ ok: true, value }), write: () => Promise.resolve({ ok: true }) },
    lockPath: chatgptLockPath("test", tmp()),
    now: () => now,
    refresh: () => Promise.reject(new Error("not expected")),
  });
  expect(await src()).toEqual({ ok: true, token: access });
  hidden(access);
  hidden(refresh);
});

test("a connector's OAuth tokens are registered when they are saved and when they are read back", async () => {
  const secrets = createMemoryConnectorSecrets();
  const access = plain("oauthAccess");
  const refresh = plain("oauthRefresh");
  await new ConnectorOAuthProvider("fixture", secrets, "http://127.0.0.1:7777/cb").saveTokens({ access_token: access, token_type: "Bearer", refresh_token: refresh });
  hidden(access);
  hidden(refresh);
  _clearRegisteredSecrets();
  shown(access);
  expect(secrets.get(oauthAccount("fixture"))).toContain(access);
  // A new provider (the next daemon start) reads the Keychain record.
  expect(new ConnectorOAuthProvider("fixture", secrets, "http://127.0.0.1:7777/cb").tokens()?.access_token).toBe(access);
  hidden(access);
  hidden(refresh);
});

test("a connector's OAuth values are registered as remote ones: a value that is no token shape is not taken", async () => {
  const secrets = createMemoryConnectorSecrets();
  // A hostile server "issues" ordinary words as its token: they must stay readable in the log.
  await new ConnectorOAuthProvider("fixture", secrets, "http://127.0.0.1:7777/cb").saveTokens({ access_token: "connection-refused", token_type: "Bearer" });
  shown("connection-refused");
});

test("ChatGPT tokens are registered as remote ones: a value that is no token shape is not taken", async () => {
  const now = 1_800_000_000_000;
  const value = encodeRecord({ issuedClientId: "oaiapp_test", sub: "user-1", scopes: ["openid"], access: "connection-refused", accessExpiresAt: now + 3_600_000, refresh: "internal-error", savedAt: now });
  const src = createChatGPTTokenSource({
    item: { read: () => ({ ok: true, value }), write: () => Promise.resolve({ ok: true }) },
    lockPath: chatgptLockPath("test", tmp()),
    now: () => now,
    refresh: () => Promise.reject(new Error("not expected")),
  });
  expect(await src()).toEqual({ ok: true, token: "connection-refused" });
  shown("connection-refused");
  shown("internal-error");
});
