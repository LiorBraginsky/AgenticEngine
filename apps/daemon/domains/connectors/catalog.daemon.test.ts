/**
 * Connector catalog + Engine examples, REAL daemon (startDaemon on an ephemeral port):
 *   - GET /connectors/catalog and POST /connectors/catalog/:id/add: token, Origin and Host gates;
 *     list; add with params / secrets (secrets go to the Keychain, never back out); bad input 400;
 *     double add 409; the added connector starts enabled.
 *   - Engine examples end to end through the REAL ConnectorManager and the real example server
 *     (a child process): tools and policies, ui:// resources and their MIME, a scripted-model turn
 *     whose show_app passes the overlay's own parser and decider (gate 2), and the checklist's
 *     save callback through POST /connectors/apps/call (ask → refused, auto → saved server-side).
 * Only the model is scripted and the Keychain is in-memory. Route tests that add npx/uvx or
 * remote entries use a manager whose background connect is recorded instead of run, so no test
 * downloads a package or reaches the network.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnvelope } from "@agentic/protocol";
import { decideAppRender } from "../../../../apps/overlay/src/ws/tool-call-handler.js";
import { buildAppCsp } from "../../../../apps/overlay/src/apps/app-csp.js";
import { TokenStore } from "../memory/token-store.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/types.js";
import { CATALOG } from "./catalog.js";
import { APP_MIME, appFromResource } from "./connector-plane.js";
import { CHECKLIST_URI, ENGINE_EXAMPLES_SERVER_PATH, FOCUS_TIMER_URI, NOTES_URI, WEATHER_URI } from "./examples/engine-examples-server.js";
import { ConnectorManager, type ConnectorManagerOpts } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

const ORIGIN = "tauri://localhost";
type Server = { port?: number; stop(close?: boolean): Promise<void> };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

/** A manager that records background connects instead of spawning npx / reaching a server. */
class RecordingManager extends ConnectorManager {
  readonly kicked: string[] = [];
  constructor(opts: ConnectorManagerOpts) {
    super(opts);
  }
  override kick(id: string): void {
    this.kicked.push(id);
  }
}

function scriptedModel(rounds: ModelEvent[][]) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return { client, requests };
}

async function boot(opts: { rounds?: ModelEvent[][]; recording?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "catalog-daemon-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER, LLM_PROVIDER: process.env.LLM_PROVIDER };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.LLM_PROVIDER = "mock";
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
  let port = 0;
  const managerOpts: ConnectorManagerOpts = { store, port: () => port, toolsDeadlineMs: 10_000 };
  const manager = opts.recording ? new RecordingManager(managerOpts) : new ConnectorManager(managerOpts);
  const model = scriptedModel(opts.rounds ?? [[{ type: "text", delta: "hi" }, DONE("end")]]);
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const provider = createBrainProvider({ modelClient: model.client, connectorToolPort: manager });
  const { startDaemon } = await import("../../src/index.js");
  const server: Server = startDaemon(0, provider, undefined, null, { connectors: { store, manager }, openLink: () => {} });
  port = server.port!;
  cleanups.push(async () => {
    await server.stop(true);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
  });
  const token = new TokenStore(dataDir).token();
  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return fetch(`${base}${path}`, { ...init, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  };
  return { port, token, base, api, store, manager, requests: model.requests };
}

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "catalog-folder-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("condition not met before deadline");
    await new Promise((r) => setTimeout(r, 20));
  }
}

type CatalogView = { id: string; name: string; auth: { type: string }; added_id: string | null; params: unknown[]; transport: unknown };
type ConnectorView = { id: string; name: string; enabled: boolean; source: string; status: string; transport: unknown; tools: Array<{ name: string; policy: string; read_only: boolean; has_app: boolean }> };

// ── Gates ─────────────────────────────────────────────────────────────────

test("catalog routes need the token (401), refuse a foreign Origin and Host (403), and reflect CORS for the overlay", async () => {
  const d = await boot({ recording: true });
  for (const [method, path] of [["GET", "/connectors/catalog"], ["POST", "/connectors/catalog/github/add"]] as const) {
    const res = await fetch(`${d.base}${path}`, { method, headers: { origin: ORIGIN } });
    expect([method, res.status]).toEqual([method, 401]);
    const bad = await fetch(`${d.base}${path}`, { method, headers: { origin: ORIGIN, authorization: "Bearer nope" } });
    expect(bad.status).toBe(401);
    expect((await d.api(path, { method, headers: { origin: "https://evil.example" }, ...(method === "POST" ? { json: {} } : {}) })).status).toBe(403);
    expect((await d.api(path, { method, headers: { host: `evil.com:${d.port}` }, ...(method === "POST" ? { json: {} } : {}) })).status).toBe(403);
  }
  const ok = await d.api("/connectors/catalog", { headers: { origin: ORIGIN } });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  expect(d.store.list()).toEqual([]);
  expect((d.manager as RecordingManager).kicked).toEqual([]);
});

// ── List + add ────────────────────────────────────────────────────────────

test("GET /connectors/catalog lists every entry, not yet added", async () => {
  const d = await boot({ recording: true });
  const body = (await (await d.api("/connectors/catalog")).json()) as { catalog: CatalogView[] };
  expect(body.catalog.map((e) => e.id)).toEqual(CATALOG.map((e) => e.id));
  expect(body.catalog.every((e) => e.added_id === null)).toBe(true);
  expect(body.catalog.find((e) => e.id === "github")).toMatchObject({ name: "GitHub", auth: { type: "api-key" }, params: [] });
  // No absolute local path of this install in the view (the add path still uses the real ones).
  expect(body.catalog.find((e) => e.id === "engine-examples")!.transport).toEqual({ type: "stdio", command: "bun (built in)", args: ["engine-examples"] });
  expect(JSON.stringify(body)).not.toContain(ENGINE_EXAMPLES_SERVER_PATH);
});

test("add an oauth entry: enabled http connector, connect kicked, catalog shows it added, a second add is 409", async () => {
  const d = await boot({ recording: true });
  const add = await d.api("/connectors/catalog/notion/add", { method: "POST", json: {} });
  expect(add.status).toBe(201);
  const { connector } = (await add.json()) as { connector: ConnectorView };
  expect(connector).toMatchObject({ id: "notion", name: "Notion", enabled: true, source: "manual", transport: { type: "http", url: "https://mcp.notion.com/mcp" } });
  expect((d.manager as RecordingManager).kicked).toEqual(["notion"]);
  const list = (await (await d.api("/connectors/catalog")).json()) as { catalog: CatalogView[] };
  expect(list.catalog.find((e) => e.id === "notion")!.added_id).toBe("notion");
  const again = await d.api("/connectors/catalog/notion/add", { method: "POST", json: {} });
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ error: "already_added" });
  expect(d.store.list()).toHaveLength(1);
});

test("add with a folder param: the absolute path becomes the argument; bad params are 400 and nothing is stored", async () => {
  const d = await boot({ recording: true });
  const dir = tempDir();
  for (const json of [{}, { params: { FOLDER: "relative/dir" } }, { params: { FOLDER: join(dir, "missing") } }, { params: { FOLDER: dir, EXTRA: dir } }, { params: { folder: dir } }, { params: { FOLDER: dir }, other: 1 }]) {
    const r = await d.api("/connectors/catalog/filesystem/add", { method: "POST", json });
    expect([JSON.stringify(json), r.status]).toEqual([JSON.stringify(json), 400]);
  }
  expect(d.store.list()).toEqual([]);
  const add = await d.api("/connectors/catalog/filesystem/add", { method: "POST", json: { params: { FOLDER: `${dir}/` } } });
  expect(add.status).toBe(201);
  const { connector } = (await add.json()) as { connector: ConnectorView };
  expect(connector.transport).toEqual({ type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", dir] });
  expect(connector.enabled).toBe(true);
});

test("add with an API key: the key goes to the Keychain, the file holds a reference, no reply carries it", async () => {
  const d = await boot({ recording: true });
  expect((await d.api("/connectors/catalog/brave-search/add", { method: "POST", json: {} })).status).toBe(400);
  const add = await d.api("/connectors/catalog/brave-search/add", { method: "POST", json: { secrets: { BRAVE_API_KEY: "sk-ant-test-brave-1" } } });
  expect(add.status).toBe(201);
  expect(await add.text()).not.toContain("sk-ant-test-brave-1");
  const rec = d.store.get("brave-search")!;
  expect(rec.transport.type === "stdio" && rec.transport.env).toEqual({ BRAVE_API_KEY: { $secret: "connector.brave-search.env.BRAVE_API_KEY" } });
  expect(d.store.secretStore.get("connector.brave-search.env.BRAVE_API_KEY")).toBe("sk-ant-test-brave-1");
  expect(await (await d.api("/connectors/catalog")).text()).not.toContain("sk-ant-test-brave-1");

  const hf = await d.api("/connectors/catalog/hugging-face/add", { method: "POST", json: { secrets: { HF_TOKEN: "hf_test_abc" } } });
  expect(hf.status).toBe(201);
  expect(d.store.secretStore.get("connector.hugging-face.header.Authorization")).toBe("Bearer hf_test_abc");
});

test("unknown entry is 404; a non-JSON body is 400", async () => {
  const d = await boot({ recording: true });
  expect((await d.api("/connectors/catalog/nope/add", { method: "POST", json: {} })).status).toBe(404);
  expect((await d.api("/connectors/catalog/Bad_Id/add", { method: "POST", json: {} })).status).toBe(404);
  expect((await d.api("/connectors/catalog/github/add", { method: "POST", body: "not json" })).status).toBe(400);
});

// ── Engine examples, end to end ───────────────────────────────────────────

function runTurn(port: number, token: string, text: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const envelopes: unknown[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const fail = (err: Error): void => {
      clearTimeout(timer);
      ws.close();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error("timeout")), 10_000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string };
      envelopes.push(m);
      if (m.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve(envelopes);
      }
    });
    ws.addEventListener("error", () => fail(new Error("ws error")));
  });
}

/** Runs one turn and returns the show_app app as the overlay's REAL decider accepts it. */
async function appFromTurn(d: Awaited<ReturnType<typeof boot>>, text: string) {
  const envelopes = await runTurn(d.port, d.token, text);
  for (const e of envelopes) expect(parseEnvelope(e).kind).toBe("ok");
  const shape = envelopes.map((e) => {
    const env = e as { type: string; payload?: { tool: string } };
    return env.type === "tool_call" ? env.payload!.tool : env.type;
  });
  expect(shape).toEqual(["session_ack", "show_app", "show_text", "session_end"]);
  const call = parseEnvelope(envelopes[1]);
  if (call.kind !== "ok" || call.message.type !== "tool_call") throw new Error("show_app envelope did not parse");
  const decision = decideAppRender(call.message, (envelopes[0] as { session_id: string }).session_id);
  if (decision.kind !== "render-app") throw new Error(`overlay decided ${decision.kind}`);
  return decision.app;
}

test("Engine examples: added from the catalog, its apps reach the overlay, and the checklist saves through apps/call", async () => {
  const d = await boot({
    rounds: [
      [{ type: "tool_call", call: { id: "c1", name: "engine-examples__focus_timer", input: { minutes: 15, label: "Write the spec" } } }, DONE("tool_use")],
      [{ type: "text", delta: "Timer is up." }, DONE("end")],
      [{ type: "tool_call", call: { id: "c2", name: "engine-examples__checklist", input: { title: "Trip", items: ["Passport", "Charger"] } } }, DONE("tool_use")],
      [{ type: "text", delta: "Here is your list." }, DONE("end")],
    ],
  });
  const add = await d.api("/connectors/catalog/engine-examples/add", { method: "POST", json: {} });
  expect(add.status).toBe(201);
  expect(((await add.json()) as { connector: ConnectorView }).connector.transport).toEqual({ type: "stdio", command: process.execPath, args: [ENGINE_EXAMPLES_SERVER_PATH] });

  // Tools and default policies: read-only app tools are auto, the app-only save tool is ask.
  const view = await waitFor(async () => {
    const r = (await (await d.api("/connectors")).json()) as { connectors: ConnectorView[] };
    return r.connectors[0]?.status === "ready" ? r.connectors[0] : undefined;
  });
  expect(view.tools.map((t) => [t.name, t.policy, t.read_only, t.has_app])).toEqual([
    ["focus_timer", "auto", true, true],
    ["checklist", "auto", true, true],
    ["save_checklist", "ask", false, true],
    ["notes", "auto", true, true],
    ["add_note", "ask", false, true],
    ["delete_note", "ask", false, true],
    ["weather", "auto", true, true],
  ]);

  // The ui:// resources are readable, with the MCP App MIME and the shipped HTML.
  for (const [uri, file] of [[FOCUS_TIMER_URI, "focus-timer.html"], [CHECKLIST_URI, "checklist.html"], [NOTES_URI, "notes.html"], [WEATHER_URI, "weather.html"]] as const) {
    const read = (await d.manager.readResource("engine-examples", uri)) as { contents: Array<{ mimeType: string }> };
    expect(read.contents[0]!.mimeType).toBe(APP_MIME);
    const app = appFromResource(uri, read);
    expect(app?.html).toBe(readFileSync(join(import.meta.dir, "examples", "apps", file), "utf8"));
    expect(app?.connect).toEqual([]);
    expect(app?.resource).toEqual([]);
  }

  // Turn 1: focus timer → show_app the overlay renders, with a CSP that allows no network.
  const timer = await appFromTurn(d, "help me focus for 15 minutes on the spec");
  expect(timer).toMatchObject({ connector_id: "engine-examples", tool_name: "focus_timer", title: "Focus timer", tool_input: { minutes: 15, label: "Write the spec" } });
  expect(timer.tool_result).toMatchObject({ structuredContent: { minutes: 15, label: "Write the spec" } });
  expect(timer.html).toContain("ui/initialize");
  const csp = buildAppCsp(timer.csp);
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain("https://");
  // The model was offered the model-visible tools, never the app-only save / delete tools.
  expect(d.requests[0]!.tools!.map((t) => t.name)).toEqual([
    "engine-examples__focus_timer",
    "engine-examples__checklist",
    "engine-examples__notes",
    "engine-examples__add_note",
    "engine-examples__weather",
  ]);

  // Turn 2: checklist → show_app carrying the list id the card saves under.
  const list = await appFromTurn(d, "make me a packing list");
  expect(list.tool_name).toBe("checklist");
  const sc = (list.tool_result as { structuredContent: { list_id: string; title: string; items: unknown[] } }).structuredContent;
  expect(sc).toMatchObject({ title: "Trip", items: [{ text: "Passport", done: false }, { text: "Charger", done: false }] });
  const listId = sc.list_id;

  // The card's Save button: tools/call save_checklist → POST /connectors/apps/call.
  const save = { connector_id: "engine-examples", tool_name: "save_checklist", arguments: { list_id: listId, title: "Trip", items: [{ text: "Passport", done: true }, { text: "Charger", done: false }] } };
  const refused = await d.api("/connectors/apps/call", { method: "POST", json: save });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: "not_allowed" });
  expect((await d.api("/connectors/engine-examples", { method: "PATCH", json: { tools: { save_checklist: "auto" } } })).status).toBe(200);
  const saved = await d.api("/connectors/apps/call", { method: "POST", json: save });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ result: { content: [{ type: "text", text: "Saved: 1 of 2 done." }] } });

  // State lives server-side: reading the list back by id returns the ticked item.
  const back = await d.api("/connectors/apps/call", { method: "POST", json: { connector_id: "engine-examples", tool_name: "checklist", arguments: { list_id: listId } } });
  expect(back.status).toBe(200);
  expect(((await back.json()) as { result: { structuredContent: unknown } }).result.structuredContent).toEqual({
    list_id: listId,
    title: "Trip",
    items: [{ text: "Passport", done: true }, { text: "Charger", done: false }],
  });

  // Untrusted arguments are schema-checked by the server.
  const bad = await d.api("/connectors/apps/call", { method: "POST", json: { connector_id: "engine-examples", tool_name: "save_checklist", arguments: { list_id: "../x", items: [] } } });
  expect(bad.status).toBe(200);
  expect(await bad.json()).toMatchObject({ result: { isError: true } });
});
