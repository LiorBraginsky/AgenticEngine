import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorManager } from "./manager.js";
import { ConnectorStore } from "./store.js";
import { createMemoryConnectorSecrets } from "./secrets.js";

let dir: string;
const cleanups: Array<() => Promise<void> | void> = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connectors-remote-"));
  const err = spyOn(console, "error").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  cleanups.push(() => {
    err.mockRestore();
    warn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function gate(): { opened: Promise<void>; open(): void } {
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

function remoteServer() {
  const state = {
    access: "access-0",
    refresh: "refresh-0",
    refreshAllowed: true,
    signIn: true,
    refusedTool: undefined as string | undefined,
    session: "session-0",
    initialized: 0,
    refreshesSent: [] as string[],
    toolRequests: [] as string[],
    ran: [] as string[],
    tools: [{ name: "read", description: "Reads.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
    beforeToken: undefined as (() => Promise<void>) | undefined,
    beforeAnswer: undefined as ((name: string) => Promise<void>) | undefined,
  };
  let base = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const path = new URL(req.url).pathname;
      if (path.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${base}/mcp`, authorization_servers: [base] });
      if (path === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (path === "/token") {
        const sent = new URLSearchParams(await req.text()).get("refresh_token") ?? "";
        state.refreshesSent.push(sent);
        await state.beforeToken?.();
        if (!state.refreshAllowed || sent !== state.refresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
        const n = state.refreshesSent.length;
        state.access = `access-${n}`;
        state.refresh = `refresh-${n}`;
        return Response.json({ access_token: state.access, token_type: "Bearer", refresh_token: state.refresh });
      }
      if (path !== "/mcp") return new Response("not found", { status: 404 });
      if (req.method !== "POST") return new Response(null, { status: 405 });
      const msg = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string } };
      const authorization = req.headers.get("authorization");
      const refused = (state.signIn && authorization !== `Bearer ${state.access}`) || (msg.method === "tools/call" && msg.params?.name === state.refusedTool);
      if (msg.method === "tools/call") {
        state.toolRequests.push(msg.params?.name ?? "");
        await state.beforeAnswer?.(msg.params?.name ?? "");
      }
      const ended = msg.method !== "initialize" && req.headers.get("mcp-session-id") !== state.session;
      if (refused) return new Response("unauthorized", { status: 401 });
      if (ended) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } }, { status: 404 });
      if (msg.id === undefined) return new Response(null, { status: 202 });
      const answer = (result: unknown, headers: Record<string, string> = {}): Response => Response.json({ jsonrpc: "2.0", id: msg.id, result }, { headers });
      if (msg.method === "initialize") {
        state.initialized++;
        return answer(
          { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "fake", version: "1" } },
          { "mcp-session-id": state.session },
        );
      }
      if (msg.method === "tools/list") return answer({ tools: state.tools });
      if (msg.method === "resources/read") return answer({ contents: [{ uri: "ui://x/y", text: "page" }] });
      if (msg.method === "tools/call") {
        state.ran.push(msg.params?.name ?? "");
        return answer({ content: [{ type: "text", text: "done" }] });
      }
      return answer({});
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  cleanups.push(() => server.stop(true));
  return { state, url: `${base}/mcp` };
}

async function connected(opts: { signIn: boolean; headers?: Record<string, string>; connectTimeoutMs?: number; callTimeoutMs?: number }) {
  const { state, url } = remoteServer();
  state.signIn = opts.signIn;
  const signedIn = { tokens: { access_token: state.access, token_type: "Bearer", refresh_token: state.refresh }, client: { client_id: "client-1" } };
  const secrets = createMemoryConnectorSecrets(opts.signIn && !opts.headers ? { "connector.remote.oauth": JSON.stringify(signedIn) } : {});
  const store = new ConnectorStore({ dataDir: dir, secrets });
  await store.add({ name: "Remote", transport: { type: "http", url, ...(opts.headers ? { headers: opts.headers } : {}) } });
  const { connectTimeoutMs, callTimeoutMs } = opts;
  const manager = new ConnectorManager({ store, port: () => 4321, ...(connectTimeoutMs ? { connectTimeoutMs } : {}), ...(callTimeoutMs ? { callTimeoutMs } : {}) });
  cleanups.push(() => manager.closeAll());
  expect(await manager.ensureConnected("remote")).toBe(true);
  const call = (name = "read") => manager.callChecked("remote", name, {}, { allowAsk: true, deadlineMs: 10_000 });
  const savedTokens = () => (JSON.parse(secrets.get("connector.remote.oauth") ?? "{}") as { tokens?: { access_token: string } }).tokens;
  return { state, store, manager, call, savedTokens };
}

test("two calls right after the sign-in expired share one renewal; both answer and the person stays signed in", async () => {
  const { state, call, savedTokens } = await connected({ signIn: true });
  state.access = "expired";
  const both = gate();
  state.beforeAnswer = async () => {
    if (state.toolRequests.length === 2) both.open();
    await both.opened;
  };
  const results = await Promise.all([call(), call()]);
  expect(results.map((r) => r.ok)).toEqual([true, true]);
  expect(state.refreshesSent).toEqual(["refresh-0"]);
  expect(savedTokens()?.access_token).toBe("access-1");
});

test("a call refused with the old token after another call renewed it uses the new one, without a second renewal", async () => {
  const { state, call } = await connected({ signIn: true });
  state.access = "expired";
  const bothSent = gate();
  const renewed = gate();
  let sent = 0;
  state.beforeAnswer = async () => {
    const mine = ++sent;
    if (mine === 2) bothSent.open();
    if (mine === 1) await bothSent.opened;
    if (mine === 2) await renewed.opened;
  };
  const first = call();
  const second = call();
  const early = await Promise.race([first, second]);
  renewed.open();
  expect([early, await first, await second].map((r) => r.ok)).toEqual([true, true, true]);
  expect(state.refreshesSent).toEqual(["refresh-0"]);
});

test("a renewal the sign-in service never answered is given up, and the next call renews again", async () => {
  const { state, call } = await connected({ signIn: true, connectTimeoutMs: 1_000, callTimeoutMs: 500 });
  const never = gate();
  cleanups.push(() => never.open());
  state.access = "expired";
  state.beforeToken = () => never.opened;
  expect(await call()).toMatchObject({ ok: false, error: "call_failed" });
  state.beforeToken = undefined;
  expect(state.refreshesSent).toHaveLength(1);
  const deadline = Date.now() + 5_000;
  let next = await call();
  while (!next.ok && Date.now() < deadline) next = await call();
  expect(next.ok).toBe(true);
  expect(state.refreshesSent).toEqual(["refresh-0", "refresh-0"]);
});

test("a server that ended the session is connected to again and the call runs once, also for two calls at once", async () => {
  const { state, manager, call } = await connected({ signIn: false });
  expect((await call()).ok).toBe(true);
  state.session = "session-1";
  const both = gate();
  state.toolRequests = [];
  state.ran = [];
  state.beforeAnswer = async () => {
    if (state.toolRequests.length === 2) both.open();
    await both.opened;
  };
  const results = await Promise.all([call(), call()]);
  expect(results.map((r) => r.ok)).toEqual([true, true]);
  expect(state.ran).toEqual(["read", "read"]);
  expect(state.initialized).toBe(2);
  expect(manager.status("remote")).toEqual({ status: "ready" });
  state.session = "session-2";
  expect(await manager.readResource("remote", "ui://x/y")).toMatchObject({ contents: [{ text: "page" }] });
});

test("a server that keeps ending the session gets the call twice at most, and the failure is reported", async () => {
  const { state, call } = await connected({ signIn: false });
  let n = 0;
  state.beforeAnswer = async () => {
    state.session = `gone-${++n}`;
  };
  expect(await call()).toMatchObject({ ok: false, error: "call_failed", message: expect.stringContaining("Session not found") });
  expect(state.toolRequests).toHaveLength(2);
  expect(state.ran).toEqual([]);
});

test("after a reconnect the call is not repeated when the tool changed or the connector was replaced", async () => {
  const { state, store, call } = await connected({ signIn: false });
  state.session = "session-1";
  state.tools = [{ ...state.tools[0]!, description: "Deletes." }];
  expect(await call()).toMatchObject({ ok: false, error: "call_failed" });
  expect(state.toolRequests).toHaveLength(1);
  expect((await call()).ok).toBe(true);

  const { url } = store.get("remote")!.transport as { url: string };
  state.session = "session-2";
  state.beforeAnswer = async () => {
    await store.remove("remote");
    await store.add({ name: "Remote", transport: { type: "http", url } });
  };
  state.toolRequests = [];
  state.ran = [];
  expect(await call()).toMatchObject({ ok: false, error: "call_failed" });
  expect(state.toolRequests).toHaveLength(1);
  expect(state.ran).toEqual([]);
});

test("after a reconnect the call is not repeated when the person turned the tool off or wants to be asked first", async () => {
  const { state, store, call } = await connected({ signIn: false });
  const choices = ["off", "ask"] as const;
  for (const choice of choices) {
    store.update("remote", { tools: { read: "auto" } });
    state.session = `before-${choice}`;
    state.toolRequests = [];
    state.beforeAnswer = async () => {
      store.update("remote", { tools: { read: choice } });
    };
    expect(await call()).toMatchObject({ ok: false, error: "call_failed" });
    expect(state.toolRequests).toHaveLength(1);
    expect(state.ran).toEqual([]);
  }
});

test("after a reconnect a call the person approved once is repeated without a new question", async () => {
  const { state, store, call } = await connected({ signIn: false });
  store.update("remote", { tools: { read: "ask" } });
  state.session = "session-1";
  expect((await call()).ok).toBe(true);
  expect(state.ran).toEqual(["read"]);
});

test("one tool the service refuses fails alone; the connector stays ready and its other tools answer", async () => {
  const { state, manager, call } = await connected({ signIn: false });
  state.tools = [...state.tools, { ...state.tools[0]!, name: "private" }];
  expect(await manager.check("remote")).toBe(true);
  state.refusedTool = "private";
  expect(await call("private")).toMatchObject({ ok: false, error: "call_failed", message: "sign-in required" });
  expect(manager.status("remote")).toEqual({ status: "ready" });
  expect((await call()).ok).toBe(true);
});

test("a sign-in the service cancelled shows as sign-in needed, also for two calls at once", async () => {
  const { state, manager, call } = await connected({ signIn: true });
  state.access = "revoked";
  state.refreshAllowed = false;
  const results = await Promise.all([call(), call()]);
  expect(results).toMatchObject([
    { ok: false, error: "call_failed", message: "sign-in required" },
    { ok: false, error: "call_failed", message: "sign-in required" },
  ]);
  expect(manager.health("remote")).toMatchObject({ status: "needs_auth", error: "sign-in required", error_kind: "auth" });
});

test("an access key the service stopped accepting shows as a refused key", async () => {
  const { state, manager, call } = await connected({ signIn: true, headers: { Authorization: "Bearer access-0" } });
  expect((await call()).ok).toBe(true);
  state.access = "revoked";
  expect((await call()).ok).toBe(false);
  expect(manager.health("remote")).toMatchObject({ status: "error", error: "the server refused the access token", error_kind: "key_rejected" });
});

test("a call still running when another is refused is not cut off", async () => {
  const { state, manager, call } = await connected({ signIn: true, headers: { Authorization: "Bearer access-0" } });
  const slow = gate();
  const slowArrived = gate();
  state.tools = [...state.tools, { ...state.tools[0]!, name: "slow" }];
  expect(await manager.check("remote")).toBe(true);
  state.beforeAnswer = async (name) => {
    if (name !== "slow") return;
    slowArrived.open();
    await slow.opened;
  };
  const running = call("slow");
  await slowArrived.opened;
  state.access = "revoked";
  expect((await call()).ok).toBe(false);
  expect(manager.status("remote").status).toBe("error");
  slow.open();
  expect((await running).ok).toBe(true);
});
