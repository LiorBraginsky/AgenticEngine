/**
 * connectors-api — fake-fetch unit tests: ok / 401 / unreachable / bad JSON per route shape,
 * plus token discipline (Bearer header only, never in the URL).
 */
import { test, expect, spyOn } from "bun:test";
import {
  listConnectors, addConnector, updateConnector, deleteConnector, previewClaudeDesktopImport,
  confirmClaudeDesktopImport, startOAuth, callAppTool, openLink, listCatalog, addFromCatalog, type ConnectorsApiDeps,
  APP_CALL_TIMEOUT_MS, OAUTH_START_TIMEOUT_MS, CATALOG_ADD_TIMEOUT_MS, CHECK_TIMEOUT_MS, checkConnector,
  type CatalogEntryView, type ConnectorView, type ImportCandidate,
} from "./connectors-api.js";

interface Call { url: string; init: RequestInit | undefined }

function deps(respond: (call: Call) => Response | Promise<Response>): { d: ConnectorsApiDeps; calls: Call[] } {
  const calls: Call[] = [];
  const d: ConnectorsApiDeps = {
    baseUrl: "http://127.0.0.1:7777",
    token: "tok-test-123",
    fetchFn: async (url, init) => { const c = { url, init }; calls.push(c); return respond(c); },
  };
  return { d, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const connector: ConnectorView = {
  id: "weather", name: "Weather", enabled: true, source: "manual", status: "ready",
  transport: { type: "http", url: "https://mcp.example.com/mcp" },
  tools: [{ name: "forecast", policy: "auto", read_only: true, has_app: true }],
};

test("listConnectors: 200 -> ok with parsed connectors; token in header only", async () => {
  const { d, calls } = deps(() => json(200, { connectors: [connector] }));
  const r = await listConnectors(d);
  expect(r).toEqual({ kind: "ok", data: [connector] });
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/connectors");
  expect(calls[0]!.url).not.toContain("tok-test-123");
  expect((calls[0]!.init!.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok-test-123");
  expect(calls[0]!.init!.method).toBe("GET");
});

test("listConnectors: 401 -> unauthorized", async () => {
  const { d } = deps(() => json(401, { error: "unauthorized" }));
  expect((await listConnectors(d)).kind).toBe("unauthorized");
});

test("listConnectors: network failure -> unreachable", async () => {
  const { d } = deps(() => { throw new TypeError("connection refused"); });
  expect((await listConnectors(d)).kind).toBe("unreachable");
});

test("listConnectors: 500 -> unreachable", async () => {
  const { d } = deps(() => json(500, { error: "boom" }));
  expect((await listConnectors(d)).kind).toBe("unreachable");
});

test("listConnectors: invalid JSON body -> bad_response", async () => {
  const { d } = deps(() => new Response("not json{", { status: 200 }));
  expect((await listConnectors(d)).kind).toBe("bad_response");
});

test("listConnectors: off-contract body (bad status enum) -> bad_response", async () => {
  const { d } = deps(() => json(200, { connectors: [{ ...connector, status: "pwned" }] }));
  expect((await listConnectors(d)).kind).toBe("bad_response");
});

test("addConnector: POSTs the body and expects 201", async () => {
  const { d, calls } = deps(() => json(201, { connector }));
  const r = await addConnector(d, { name: "Weather", transport: { type: "http", url: "https://mcp.example.com/mcp" } });
  expect(r.kind).toBe("ok");
  expect(calls[0]!.init!.method).toBe("POST");
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ name: "Weather", transport: { type: "http", url: "https://mcp.example.com/mcp" } });
});

test("addConnector: 400 -> rejected with the daemon's error/message", async () => {
  const { d } = deps(() => json(400, { error: "bad_body", message: "url must be https" }));
  expect(await addConnector(d, { name: "x", transport: { type: "http", url: "http://x" } }))
    .toEqual({ kind: "rejected", status: 400, error: "bad_body", message: "url must be https" });
});

test("updateConnector: PATCH with encoded id; 404 -> not_found", async () => {
  const { d, calls } = deps(() => json(404, { error: "not_found" }));
  const r = await updateConnector(d, "a/b", { enabled: false });
  expect(r.kind).toBe("not_found");
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/connectors/a%2Fb");
  expect(calls[0]!.init!.method).toBe("PATCH");
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ enabled: false });
});

test("deleteConnector: 204 -> ok", async () => {
  const { d, calls } = deps(() => new Response(null, { status: 204 }));
  expect((await deleteConnector(d, "weather")).kind).toBe("ok");
  expect(calls[0]!.init!.method).toBe("DELETE");
});

test("import preview / confirm: bodies and parsed results", async () => {
  const candidate: ImportCandidate = { name: "fs", id: "fs", transport: { type: "stdio", command: "npx", args: ["-y", "x"] }, secret_keys: ["API_KEY"], exists: false };
  const { d, calls } = deps((c) => {
    const body = JSON.parse(String(c.init!.body)) as { confirm: boolean };
    return body.confirm ? json(200, { imported: ["fs"], skipped: [] }) : json(200, { candidates: [candidate] });
  });
  expect(await previewClaudeDesktopImport(d)).toEqual({ kind: "ok", data: [candidate] });
  expect(await confirmClaudeDesktopImport(d, ["fs"])).toEqual({ kind: "ok", data: { imported: ["fs"], skipped: [] } });
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ confirm: false });
  expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({ confirm: true, names: ["fs"] });
});

test("import preview: 404 (Claude Desktop config missing) -> not_found", async () => {
  const { d } = deps(() => json(404, { error: "not_found" }));
  expect((await previewClaudeDesktopImport(d)).kind).toBe("not_found");
});

test("startOAuth: ok returns the URL; 409 -> rejected; non-http URL -> bad_response", async () => {
  let reply: Response = json(200, { authorization_url: "https://auth.example.com/authorize?x=1" });
  const { d } = deps(() => reply);
  expect(await startOAuth(d, "weather")).toEqual({ kind: "ok", data: "https://auth.example.com/authorize?x=1" });
  reply = json(409, { error: "not_oauth" });
  expect(await startOAuth(d, "weather")).toEqual({ kind: "rejected", status: 409, error: "not_oauth" });
  reply = json(200, { authorization_url: "javascript:alert(1)" });
  expect((await startOAuth(d, "weather")).kind).toBe("bad_response");
});

test("callAppTool: ok passes result through; 403 -> rejected; 502 -> failed", async () => {
  let reply: Response = json(200, { result: { content: [{ type: "text", text: "hi" }] } });
  const { d, calls } = deps(() => reply);
  expect(await callAppTool(d, { connector_id: "weather", tool_name: "forecast", arguments: { a: 1 } }))
    .toEqual({ kind: "ok", data: { content: [{ type: "text", text: "hi" }] } });
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ connector_id: "weather", tool_name: "forecast", arguments: { a: 1 } });
  reply = json(403, { error: "not_allowed", message: "tool is off" });
  expect(await callAppTool(d, { connector_id: "weather", tool_name: "x", arguments: {} }))
    .toEqual({ kind: "rejected", status: 403, error: "not_allowed", message: "tool is off" });
  reply = json(502, { error: "call_failed" });
  expect((await callAppTool(d, { connector_id: "weather", tool_name: "x", arguments: {} })).kind).toBe("failed");
});

test("openLink: 204 -> ok; non-http(s) URL is refused client-side without a request", async () => {
  const { d, calls } = deps(() => new Response(null, { status: 204 }));
  expect((await openLink(d, "https://example.com/a")).kind).toBe("ok");
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ url: "https://example.com/a" });
  expect((await openLink(d, "file:///etc/passwd")).kind).toBe("rejected");
  expect((await openLink(d, "javascript:alert(1)")).kind).toBe("rejected");
  expect(calls).toHaveLength(1);
});

test("slow routes: client timeouts exceed the daemon's worst case (apps/call ≥ 15 s connect + 30 s call; oauth/start ≥ 15 s discovery)", async () => {
  // Daemon side: APP_CALL_DEADLINE_MS = 45 s, OAUTH_START_DEADLINE_MS = 15 s (connectors/manager.ts).
  expect(APP_CALL_TIMEOUT_MS).toBeGreaterThan(15_000 + 30_000);
  expect(OAUTH_START_TIMEOUT_MS).toBeGreaterThan(15_000);
  const delays: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return realSetTimeout(fn, ms);
  }) as typeof setTimeout);
  try {
    // Even with a short default for the quick routes, the slow routes keep their own timeout.
    const { d } = deps(() => json(200, { result: {}, authorization_url: "https://auth.example.com/a" }));
    d.timeoutMs = 8000;
    await callAppTool(d, { connector_id: "weather", tool_name: "forecast", arguments: {} });
    await startOAuth(d, "weather");
    await listConnectors(d);
  } finally {
    spy.mockRestore();
  }
  expect(delays).toEqual([APP_CALL_TIMEOUT_MS, OAUTH_START_TIMEOUT_MS, 8000]);
});

test("catalog add: client timeout ≥ 25 s (a Keychain write may show a system prompt), not the quick-route default", async () => {
  expect(CATALOG_ADD_TIMEOUT_MS).toBeGreaterThanOrEqual(25_000);
  const delays: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return realSetTimeout(fn, ms);
  }) as typeof setTimeout);
  try {
    const { d } = deps(() => json(409, { error: "already_added" }));
    d.timeoutMs = 8000;
    await addFromCatalog(d, "brave-search", { secrets: { BRAVE_API_KEY: "test-key" } });
  } finally {
    spy.mockRestore();
  }
  expect(delays).toEqual([CATALOG_ADD_TIMEOUT_MS]);
});

// ── Catalog ───────────────────────────────────────────────────────────────

const catalogEntry: CatalogEntryView = {
  id: "filesystem", name: "Files (one folder)", description: "Read files in one folder.", category: "files",
  transport: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"] },
  params: [{ name: "FOLDER", label: "Folder", kind: "directory" }],
  auth: { type: "none" }, docs_url: "https://example.com/docs", added_id: null,
};

test("listCatalog: 200 -> ok with parsed entries; GET /connectors/catalog with the token in the header", async () => {
  const oauth: CatalogEntryView = { ...catalogEntry, id: "github", auth: { type: "oauth" }, params: [], added_id: "github", transport: { type: "http", url: "https://api.githubcopilot.com/mcp" } };
  const { d, calls } = deps(() => json(200, { catalog: [catalogEntry, oauth] }));
  expect(await listCatalog(d)).toEqual({ kind: "ok", data: [catalogEntry, oauth] });
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/connectors/catalog");
  expect(calls[0]!.init!.method).toBe("GET");
  expect((calls[0]!.init!.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok-test-123");
});

test("listCatalog: a body off the contract is bad_response, never cast through", async () => {
  for (const body of [{ catalog: [{ ...catalogEntry, auth: { type: "magic" } }] }, { catalog: [{ ...catalogEntry, added_id: undefined }] }, { entries: [] }]) {
    const { d } = deps(() => json(200, body));
    expect((await listCatalog(d)).kind).toBe("bad_response");
  }
});

test("addFromCatalog: POSTs params and secrets to /connectors/catalog/:id/add; 201 -> the connector; 400/409 -> rejected with the daemon's message", async () => {
  const { d, calls } = deps(() => json(201, { connector }));
  const r = await addFromCatalog(d, "filesystem", { params: { FOLDER: "/Users/me/notes" }, secrets: { K: "sk-ant-test-1" } });
  expect(r).toEqual({ kind: "ok", data: connector });
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/connectors/catalog/filesystem/add");
  expect(calls[0]!.init!.method).toBe("POST");
  expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ params: { FOLDER: "/Users/me/notes" }, secrets: { K: "sk-ant-test-1" } });

  const bad = deps(() => json(400, { error: "bad_request", message: "Folder is not an existing folder" }));
  expect(await addFromCatalog(bad.d, "filesystem", {})).toEqual({ kind: "rejected", status: 400, error: "bad_request", message: "Folder is not an existing folder" });
  const dup = deps(() => json(409, { error: "already_added" }));
  expect(await addFromCatalog(dup.d, "github")).toMatchObject({ kind: "rejected", status: 409, error: "already_added" });
  expect(JSON.parse(String(dup.calls[0]!.init!.body))).toEqual({});
});

test("checkConnector: POST /connectors/:id/check with a timeout above the daemon's 20 s check deadline; parses error_kind and checked_at", async () => {
  expect(CHECK_TIMEOUT_MS).toBeGreaterThan(20_000);
  const view: ConnectorView = {
    id: "files", name: "Files", enabled: true, source: "manual", status: "error", error: "spawn npx ENOENT",
    error_kind: "not_installed", checked_at: 1_800_000_000_000, transport: { type: "stdio", command: "npx", args: [] }, tools: [],
  };
  const delays: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return realSetTimeout(fn, ms);
  }) as typeof setTimeout);
  let r;
  const { d, calls } = deps(() => json(200, { connector: view }));
  try {
    d.timeoutMs = 8000;
    r = await checkConnector(d, "files");
  } finally {
    spy.mockRestore();
  }
  expect(delays).toEqual([CHECK_TIMEOUT_MS]);
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/connectors/files/check");
  expect(calls[0]!.init!.method).toBe("POST");
  expect(r).toEqual({ kind: "ok", data: view });
});
