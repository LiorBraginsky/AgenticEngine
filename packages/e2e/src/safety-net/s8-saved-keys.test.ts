/**
 * Safety net S8. A data dir and Keychain as an installation has them before the restructure. The
 * Keychain (service "agentic-engine") holds every family of item the daemon reads today, each
 * under today's name and in today's shape (read from the code), written by hand here, not by
 * today's writers:
 *   - provider keys (apps/daemon/domains/secrets/cloud-secrets.ts): ANTHROPIC_API_KEY,
 *     OPENAI_API_KEY, GOOGLE_API_KEY, COMPAT_<ENDPOINT>_API_KEY; the plain value;
 *   - connector secrets (apps/daemon/domains/connectors/secrets.ts), base64 of the value:
 *     connector.<id>.header.<NAME> (an http header), connector.<id>.env.<NAME> (a stdio
 *     server's env), connector.<id>.oauth (the JSON of OAuth tokens + client information);
 *   - the ChatGPT sign-in (apps/daemon/domains/models/chatgpt-auth/oauth-item-store.ts,
 *     record.ts): CHATGPT_OAUTH, a chunked item: header `v1.<gen>.<bank>.<n>` plus chunks
 *     CHATGPT_OAUTH_<bank><i> = `<gen>.<part>` of the base64url JSON record.
 * settings.json names the ChatGPT plan as the brain and a remote endpoint; connectors.json refers
 * to the secrets by account. The daemon process starts on that fake Keychain (keychain-seed.ts);
 * nobody enters a key or signs in.
 *
 * Observed, on a fresh daemon and again after a restart:
 *   - provider keys: the key states Settings shows (GET /settings);
 *   - header and OAuth secrets: the Authorization each connector's server (loopback) receives;
 *   - env secret: the stdio connector is connected (GET /connectors); its server
 *     (stdio-env-server.ts) exits at once unless its env holds exactly the saved value;
 *   - ChatGPT sign-in: where a typed turn's request goes. Every https request of the daemon goes
 *     to a loopback proxy that opens no tunnel (refusing-proxy.ts), so nothing leaves the
 *     machine. Signed in, the turn's request goes to the plan's host (and then fails, offline);
 *     not signed in, nothing is requested (the control below). The turn's own answer cannot tell
 *     the two apart: offline, both end in the same error (session_end "error"; Settings shows
 *     "provider_failure").
 *
 * Not covered: CHATGPT_HOST_ID (read only by the sign-in script, never by the daemon); that a
 * provider key's VALUE reaches its vendor (keys go only to pinned https vendor hosts or to
 * non-loopback https endpoints, which a loopback test server cannot be); the real macOS Keychain
 * (the owner's live check). Only the in-memory fake Keychain is used here.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation, KEYCHAIN_SERVICE, localModelSettings, waitFor, type Daemon } from "./harness.js";
import type { SeedItem } from "./keychain-seed.js";
import { McpServer } from "./mcp-server.js";
import { RefusingProxy } from "./refusing-proxy.js";
import { ScriptedModel } from "./scripted-model.js";
import { ENV_NAME, sha256 } from "./stdio-env-server.js";

// Obvious fakes, assembled at run time; never sent anywhere but the loopback servers here.
const fake = (what: string): string => ["test", what, "safety-net", "not-a-real-key"].join("-");
const KEYS = {
  ANTHROPIC_API_KEY: fake("anthropic"),
  OPENAI_API_KEY: fake("openai"),
  GOOGLE_API_KEY: fake("google"),
  COMPAT_REMOTE_LLM_API_KEY: fake("remote-llm"),
};
const HEADER_AUTH = `Bearer ${fake("notebook")}`;
const HEADER_ACCOUNT = "connector.notebook.header.Authorization";
const OAUTH_ACCESS = fake("calendar-access");
const OAUTH_ACCOUNT = "connector.calendar.oauth";
const ENV_VALUE = fake("vault");
const ENV_ACCOUNT = `connector.vault.env.${ENV_NAME}`;
const STDIO_SERVER = `${import.meta.dir}/stdio-env-server.ts`;
const CHATGPT_ACCOUNT = "CHATGPT_OAUTH";
/** The plan's host: the pinned base URL of the ChatGPT adapter (apps/daemon/domains/models/adapters/openai.ts). */
const PLAN_HOST = "api.openai.com:443";

const base64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const item = (account: string, value: string): SeedItem => ({ service: KEYCHAIN_SERVICE, account, value });

/** The ChatGPT sign-in record as chatgpt-sign-in leaves it: chunked, the access token a long JWT. */
function chatgptItems(): SeedItem[] {
  const now = Date.now();
  const record = {
    issuedClientId: "oaiapp_safety-net-test",
    sub: "user-safety-net-test",
    scopes: ["openid", "offline_access", "chatgpt.tokens.use.direct"],
    // Longer than one chunk (3000 characters), as a real access token makes the record.
    access: `${fake("chatgpt-access")}.${"x".repeat(4_000)}`,
    accessExpiresAt: now + 24 * 3600_000,
    refresh: fake("chatgpt-refresh"),
    savedAt: now,
  };
  const value = Buffer.from(JSON.stringify(record), "utf8").toString("base64url");
  const gen = "5afe7e575afe7e57";
  const parts: string[] = [];
  for (let i = 0; i < value.length; i += 3_000) parts.push(value.slice(i, i + 3_000));
  return [item(CHATGPT_ACCOUNT, `v1.${gen}.a.${parts.length}`), ...parts.map((p, i) => item(`${CHATGPT_ACCOUNT}_a${i}`, `${gen}.${p}`))];
}

function keychain(withChatgpt: boolean): SeedItem[] {
  return [
    ...Object.entries(KEYS).map(([account, value]) => item(account, value)),
    item(HEADER_ACCOUNT, base64(HEADER_AUTH)),
    item(ENV_ACCOUNT, base64(ENV_VALUE)),
    item(
      OAUTH_ACCOUNT,
      base64(JSON.stringify({
        tokens: { access_token: OAUTH_ACCESS, token_type: "Bearer", expires_in: 3600, refresh_token: fake("calendar-refresh"), scope: "calendar" },
        client: { client_id: "safety-net-client", redirect_uris: ["http://127.0.0.1/connectors/oauth/callback"], client_name: "Agentic Engine" },
      })),
    ),
    ...(withChatgpt ? chatgptItems() : []),
  ];
}

interface Servers {
  model: ScriptedModel;
  notebook: McpServer;
  calendar: McpServer;
  proxy: RefusingProxy;
}

function installation(s: Servers, withChatgpt: boolean): Installation {
  const local = (model: string) => `openai-compat:${model}@scripted`;
  return new Installation({
    settings: localModelSettings(s.model.baseUrl, {
      // The brain on the ChatGPT plan; the other roles on the loopback model, so no turn needs a vendor key.
      models: { brain: "chatgpt:gpt-6.2-sol", fast: local("scripted-fast"), memory: local("scripted-memory") },
      endpoints: {
        scripted: { baseUrl: s.model.baseUrl, profile: "generic" },
        "remote-llm": { baseUrl: "https://llm.example.invalid/v1", profile: "generic" },
      },
    }),
    connectors: {
      version: 1,
      connectors: [
        { id: "notebook", name: "Notebook", enabled: true, source: "manual", transport: { type: "http", url: s.notebook.url, headers: { Authorization: { $secret: HEADER_ACCOUNT } } }, tools: {} },
        { id: "calendar", name: "Calendar", enabled: true, source: "manual", transport: { type: "http", url: s.calendar.url, headers: {}, oauth: true }, tools: {} },
        {
          id: "vault",
          name: "Vault",
          enabled: true,
          source: "manual",
          transport: { type: "stdio", command: process.execPath, args: [STDIO_SERVER, sha256(ENV_VALUE)], env: { [ENV_NAME]: { $secret: ENV_ACCOUNT } } },
          tools: {},
        },
      ],
    },
    keychain: keychain(withChatgpt),
    env: { HTTPS_PROXY: s.proxy.url, NO_PROXY: "127.0.0.1,localhost" },
  });
}

type View = { status: { keys: { name: string; state: string }[] } };
type Observed = {
  keys: Record<string, string>;
  connectors: Record<string, string>;
  sentAuthorization: { notebook: (string | null)[]; calendar: (string | null)[] };
  /** Where the typed turn's https requests went (host:port). */
  chatgptTurnRequested: string[];
};

/** A typed turn, to its end (the brain is the ChatGPT plan). */
async function typedTurn(d: Daemon): Promise<void> {
  const main = await d.openMain();
  try {
    await main.turn("Hello, are you there?", { timeoutMs: 20_000 });
  } finally {
    await main.close();
  }
}

async function observe(d: Daemon, s: Servers): Promise<Observed> {
  const from = { notebook: s.notebook.authorizations.length, calendar: s.calendar.authorizations.length };
  const view = await d.api<View>("GET", "/settings");
  const connectors = await waitFor("the connectors to finish connecting", async () => {
    const r = await d.api<{ connectors: { id: string; status: string }[] }>("GET", "/connectors");
    const settled = r.body.connectors.every((c) => c.status === "ready" || c.status === "error" || c.status === "needs_auth");
    return r.body.connectors.length === 3 && settled ? Object.fromEntries(r.body.connectors.map((c) => [c.id, c.status])) : undefined;
  }, 15_000);
  const beforeTurn = s.proxy.targets.length;
  await typedTurn(d);
  return {
    keys: Object.fromEntries(view.body.status.keys.map((k) => [k.name, k.state])),
    connectors,
    sentAuthorization: {
      notebook: [...new Set(s.notebook.authorizations.slice(from.notebook))],
      calendar: [...new Set(s.calendar.authorizations.slice(from.calendar))],
    },
    chatgptTurnRequested: [...new Set(s.proxy.targets.slice(beforeTurn))],
  };
}

let servers: Servers | undefined;
const installs: Installation[] = [];

afterAll(async () => {
  for (const i of installs) await i.dispose();
  await servers?.model.stop();
  await servers?.notebook.stop();
  await servers?.calendar.stop();
  await servers?.proxy.stop();
});

let run: { fresh: Observed; afterRestart: Observed; control: Observed };

beforeAll(async () => {
  const proxy = await RefusingProxy.start();
  const s: Servers = { proxy, model: new ScriptedModel(() => ({ text: "ok" })), notebook: new McpServer(), calendar: new McpServer() };
  servers = s;
  const inst = installation(s, true);
  installs.push(inst);
  const fresh = await observe(await inst.start(), s);
  const afterRestart = await observe(await inst.restart(), s);
  await inst.stop();
  // Control: the same installation without the ChatGPT sign-in.
  const without = installation(s, false);
  installs.push(without);
  const control = await observe(await without.start(), s);
  run = { fresh, afterRestart, control };
}, 45_000);

test("S8 Keys saved before the restructure are read after it without being entered again.", () => {
  const present = Object.fromEntries(Object.keys(KEYS).map((k) => [k, "present"]));
  present["MODEL_XAI_API_KEY"] = "missing";
  for (const r of [run.fresh, run.afterRestart]) {
    expect(r.keys).toEqual(present);
    expect(r.connectors).toEqual({ notebook: "ready", calendar: "ready", vault: "ready" });
    expect(r.sentAuthorization).toEqual({ notebook: [HEADER_AUTH], calendar: [`Bearer ${OAUTH_ACCESS}`] });
    expect(r.chatgptTurnRequested).toEqual([PLAN_HOST]);
  }
});

test("S8 control: without the saved ChatGPT sign-in, the typed turn requests nothing", () => {
  expect(run.control.chatgptTurnRequested).toEqual([]);
});
