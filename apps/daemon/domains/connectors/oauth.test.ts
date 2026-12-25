import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorManager } from "./manager.js";
import { OAUTH_STATE_TTL_MS, PendingOAuthFlows, ConnectorOAuthProvider } from "./oauth.js";
import { ConnectorStore } from "./store.js";
import { createMemoryConnectorSecrets } from "./secrets.js";

const ACCESS = "fake-access-token-for-tests";

function fakeOAuthMcpServer() {
  const seen = { registrations: 0, clientNames: [] as unknown[], tokenRequests: [] as URLSearchParams[] };
  let base = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({ resource: `${base}/mcp`, authorization_servers: [base] });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (url.pathname === "/register") {
        seen.registrations++;
        const body = (await req.json()) as Record<string, unknown>;
        seen.clientNames.push(body["client_name"]);
        return Response.json({ ...body, client_id: "fake-client-id" }, { status: 201 });
      }
      if (url.pathname === "/token") {
        seen.tokenRequests.push(new URLSearchParams(await req.text()));
        return Response.json({ access_token: ACCESS, token_type: "Bearer", expires_in: 3600, refresh_token: "fake-refresh" });
      }
      if (url.pathname === "/mcp") {
        if (req.headers.get("authorization") !== `Bearer ${ACCESS}`) {
          return new Response("unauthorized", {
            status: 401,
            headers: { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` },
          });
        }
        if (req.method !== "POST") return new Response(null, { status: 405 });
        const msg = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string } };
        if (msg.id === undefined) return new Response(null, { status: 202 });
        const result =
          msg.method === "initialize"
            ? { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
            : msg.method === "tools/list"
              ? { tools: [{ name: "whoami", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }
              : {};
        return Response.json({ jsonrpc: "2.0", id: msg.id, result });
      }
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  return { server, seen };
}

let dir: string;
let cleanup: Array<() => Promise<void> | void> = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connectors-oauth-"));
});
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
  rmSync(dir, { recursive: true, force: true });
});

test("401 ⇒ needs_auth without registering a client; start → callback stores tokens; then the connector is ready", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => err.mockRestore());
  const { server, seen } = fakeOAuthMcpServer();
  cleanup.push(() => server.stop(true));
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  await store.add({ name: "Remote", transport: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } });
  let now = 1_000_000;
  const m = new ConnectorManager({ store, port: () => 4321, now: () => now });
  cleanup.push(() => m.closeAll());

  expect(await m.ensureConnected("remote")).toBe(false);
  expect(m.status("remote")).toEqual({ status: "needs_auth", error: "sign-in required" });
  expect(seen.registrations).toBe(0);
  expect(store.get("remote")!.transport).toMatchObject({ oauth: true });

  const start = await m.startOAuth("remote");
  expect(start.ok).toBe(true);
  expect(seen.clientNames).toEqual(["Engine"]);
  if (!start.ok) return;
  const authUrl = new URL(start.authorization_url);
  expect(authUrl.pathname).toBe("/authorize");
  expect(authUrl.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:4321/connectors/oauth/callback");
  expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
  const state = authUrl.searchParams.get("state")!;
  expect(state.length).toBeGreaterThan(10);

  expect(await m.finishOAuth("wrong-state", "code-1")).toBe(false);
  expect(await m.finishOAuth(state, "code-1")).toBe(true);
  expect(seen.tokenRequests.at(-1)!.get("code")).toBe("code-1");
  expect(seen.tokenRequests.at(-1)!.get("code_verifier")).toBeTruthy();
  expect(await m.finishOAuth(state, "code-1")).toBe(false);
  expect(JSON.parse(secrets.get("connector.remote.oauth")!)).toMatchObject({ tokens: { access_token: ACCESS }, client: { client_id: "fake-client-id" } });

  now += 60_000;
  expect(await m.ensureConnected("remote")).toBe(true);
  expect(m.cachedTools("remote")!.map((t) => t.name)).toEqual(["whoami"]);
});

test("oauth/start on a stdio connector is not_oauth; unknown id is not_found", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add({ name: "local", transport: { type: "stdio", command: "x" } });
  const m = new ConnectorManager({ store, port: () => 1 });
  expect(await m.startOAuth("local")).toEqual({ ok: false, error: "not_oauth" });
  expect(await m.startOAuth("nope")).toEqual({ ok: false, error: "not_found" });
});

test("pending OAuth state: single use and 10 minute TTL", () => {
  let now = 0;
  const flows = new PendingOAuthFlows(() => now);
  const provider = new ConnectorOAuthProvider("x", createMemoryConnectorSecrets(), "http://127.0.0.1:1/cb", "s1");
  flows.add("s1", { connectorId: "x", provider, serverUrl: "https://a" });
  expect(flows.take("s1")?.connectorId).toBe("x");
  expect(flows.take("s1")).toBeUndefined();
  flows.add("s2", { connectorId: "x", provider, serverUrl: "https://a" });
  now += OAUTH_STATE_TTL_MS;
  expect(flows.take("s2")).toBeUndefined();
});

test("a connector removed while its code is exchanged leaves no tokens, also when it was added again at another URL", async () => {
  const { server, seen } = fakeOAuthMcpServer();
  cleanup.push(() => server.stop(true));
  const url = `http://127.0.0.1:${server.port}/mcp`;
  for (const addedAgain of [false, true]) {
    const secrets = createMemoryConnectorSecrets();
    const dataDir = join(dir, String(addedAgain));
    mkdirSync(dataDir);
    const store = new ConnectorStore({ dataDir, secrets });
    await store.add({ name: "Remote", transport: { type: "http", url } });
    const removeDuringExchange = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const res = await fetch(input, init);
      if (new URL(input instanceof Request ? input.url : input).pathname === "/token") {
        await store.remove("remote");
        if (addedAgain) await store.add({ name: "Remote", transport: { type: "http", url: `http://127.0.0.1:${server.port}/other` } });
      }
      return res;
    };
    const m = new ConnectorManager({ store, port: () => 4321, fetch: Object.assign(removeDuringExchange, { preconnect: fetch.preconnect }) });
    cleanup.push(() => m.closeAll());
    const start = await m.startOAuth("remote");
    if (!start.ok) throw new Error(`oauth start failed: ${start.error}`);
    const exchanged = seen.tokenRequests.length;
    expect(await m.finishOAuth(new URL(start.authorization_url).searchParams.get("state")!, "code-1")).toBe(false);
    expect(seen.tokenRequests).toHaveLength(exchanged + 1);
    expect(store.get("remote") !== undefined).toBe(addedAgain);
    expect(secrets.get("connector.remote.oauth")).toBeUndefined();
  }
});

test("a pending OAuth flow dies with its connector: disconnect/remove drops it; a changed URL is never exchanged", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => err.mockRestore());
  const { server, seen } = fakeOAuthMcpServer();
  cleanup.push(() => server.stop(true));
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  await store.add({ name: "Remote", transport: { type: "http", url } });
  const m = new ConnectorManager({ store, port: () => 4321 });
  cleanup.push(() => m.closeAll());
  const stateOf = async (): Promise<string> => {
    const start = await m.startOAuth("remote");
    if (!start.ok) throw new Error(`oauth start failed: ${start.error}`);
    return new URL(start.authorization_url).searchParams.get("state")!;
  };

  const s1 = await stateOf();
  await m.disconnect("remote");
  expect(await m.finishOAuth(s1, "code-1")).toBe(false);

  const s2 = await stateOf();
  await store.remove("remote");
  expect(await m.finishOAuth(s2, "code-2")).toBe(false);

  await store.add({ name: "Remote", transport: { type: "http", url } });
  const s3 = await stateOf();
  await store.remove("remote");
  await store.add({ name: "Remote", transport: { type: "http", url: `http://127.0.0.1:${server.port}/other` } });
  expect(await m.finishOAuth(s3, "code-3")).toBe(false);

  expect(seen.tokenRequests).toHaveLength(0);
  expect(secrets.get("connector.remote.oauth")).toBeUndefined();
});

for (const [name, record] of [
  ["not JSON", `{"tokens":{"access_token":"${ACCESS}"`],
  ["an unexpected shape", JSON.stringify({ tokens: { access_token: 7, refresh_token: ACCESS } })],
] as const) {
  test(`a saved sign-in that is ${name} is reported, not taken for a missing one, and a new sign-in replaces it`, async () => {
    const printed: string[] = [];
    const err = spyOn(console, "error").mockImplementation((...args: unknown[]) => void printed.push(args.join(" ")));
    cleanup.push(() => err.mockRestore());
    const { server } = fakeOAuthMcpServer();
    cleanup.push(() => server.stop(true));
    const secrets = createMemoryConnectorSecrets({ "connector.remote.oauth": record });
    const store = new ConnectorStore({ dataDir: dir, secrets });
    await store.add({ name: "Remote", transport: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } });
    const m = new ConnectorManager({ store, port: () => 4321 });
    cleanup.push(() => m.closeAll());

    expect(await m.ensureConnected("remote")).toBe(false);
    expect(m.status("remote")).toEqual({ status: "needs_auth", error: "the saved sign-in could not be read; sign in again" });
    expect(printed.filter((l) => l.includes("the saved sign-in of remote could not be read"))).toHaveLength(1);
    expect(printed.join("\n")).not.toContain(ACCESS);
    expect(secrets.get("connector.remote.oauth")).toBe(record);

    const start = await m.startOAuth("remote");
    if (!start.ok) throw new Error("the sign-in did not start");
    expect(await m.finishOAuth(new URL(start.authorization_url).searchParams.get("state")!, "code-1")).toBe(true);
    expect(await m.ensureConnected("remote")).toBe(true);
    expect(m.status("remote")).toEqual({ status: "ready" });
  });
}
