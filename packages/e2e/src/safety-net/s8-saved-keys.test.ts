/**
 * Safety net S8. A data dir and Keychain as an installation has them before the restructure: the
 * Keychain (service "agentic-engine") holds the provider keys under today's item names
 * (packages/daemon/src/secrets/cloud-secrets.ts: ANTHROPIC_API_KEY, OPENAI_API_KEY,
 * GOOGLE_API_KEY, COMPAT_<ENDPOINT>_API_KEY) and a connector's header secret under
 * connector.<id>.header.<NAME>, base64 as today's writer stores it
 * (packages/daemon/src/connectors/secrets.ts); settings.json names a remote endpoint and
 * connectors.json refers to the secret by account. The daemon process starts on that fake
 * Keychain (keychain-seed.ts); nobody enters a key.
 *
 * Observed: the key states Settings shows (GET /settings), and the Authorization header the
 * connector's server receives, on a fresh daemon and again after a restart.
 *
 * Only the in-memory fake Keychain is used here. That the real macOS Keychain items are read is
 * the owner's live check.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation, KEYCHAIN_SERVICE, localModelSettings, waitFor, type Daemon } from "./harness.js";
import { McpServer } from "./mcp-server.js";
import { ScriptedModel } from "./scripted-model.js";

// Obvious fakes, assembled at run time; never sent anywhere but the loopback servers here.
const fake = (what: string): string => ["test", what, "safety-net", "not-a-real-key"].join("-");
const KEYS = {
  ANTHROPIC_API_KEY: fake("anthropic"),
  OPENAI_API_KEY: fake("openai"),
  GOOGLE_API_KEY: fake("google"),
  COMPAT_REMOTE_LLM_API_KEY: fake("remote-llm"),
};
const CONNECTOR_AUTH = `Bearer ${fake("notebook")}`;
const HEADER_ACCOUNT = "connector.notebook.header.Authorization";

let model: ScriptedModel | undefined;
let mcp: McpServer | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
  await mcp?.stop();
});

function installation(model: ScriptedModel, mcp: McpServer): Installation {
  return new Installation({
  settings: localModelSettings(model.baseUrl, {
    endpoints: {
      scripted: { baseUrl: model.baseUrl, profile: "generic" },
      "remote-llm": { baseUrl: "https://llm.example.invalid/v1", profile: "generic" },
    },
  }),
  connectors: {
    version: 1,
    connectors: [
      {
        id: "notebook",
        name: "Notebook",
        enabled: true,
        source: "manual",
        transport: { type: "http", url: mcp.url, headers: { Authorization: { $secret: HEADER_ACCOUNT } } },
        tools: {},
      },
    ],
  },
  keychain: [
    ...Object.entries(KEYS).map(([account, value]) => ({ service: KEYCHAIN_SERVICE, account, value })),
    { service: KEYCHAIN_SERVICE, account: HEADER_ACCOUNT, value: Buffer.from(CONNECTOR_AUTH, "utf8").toString("base64") },
  ],
  });
}

type View = { status: { keys: { name: string; state: string }[] }; keyEntry: boolean };

async function observe(d: Daemon, mcp: McpServer): Promise<{ keys: Record<string, string>; connector: string; sentAuthorization: (string | null)[] }> {
  const from = mcp.authorizations.length;
  const view = await d.api<View>("GET", "/settings");
  const status = await waitFor("the connector to finish connecting", async () => {
    const r = await d.api<{ connectors: { status: string }[] }>("GET", "/connectors");
    const s = r.body.connectors[0]?.status;
    return s === "ready" || s === "error" || s === "needs_auth" ? s : undefined;
  }, 15_000);
  return {
    keys: Object.fromEntries(view.body.status.keys.map((k) => [k.name, k.state])),
    connector: status,
    sentAuthorization: [...new Set(mcp.authorizations.slice(from))],
  };
}

let run: { fresh: Awaited<ReturnType<typeof observe>>; afterRestart: Awaited<ReturnType<typeof observe>> };

beforeAll(async () => {
  const m = new ScriptedModel(() => ({ text: "ok" }));
  model = m;
  const server = new McpServer();
  mcp = server;
  inst = installation(m, server);
  const fresh = await observe(await inst.start(), server);
  const afterRestart = await observe(await inst.restart(), server);
  run = { fresh, afterRestart };
}, 30_000);

test("S8 Keys saved before the restructure are read after it without being entered again.", () => {
  const present = Object.fromEntries(Object.keys(KEYS).map((k) => [k, "present"]));
  for (const r of [run.fresh, run.afterRestart]) {
    expect(r.keys).toEqual(present);
    expect(r.connector).toBe("ready");
    expect(r.sentAuthorization).toEqual([CONNECTOR_AUTH]);
  }
});
