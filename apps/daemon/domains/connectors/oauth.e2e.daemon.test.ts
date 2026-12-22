/**
 * OAuth sign-in for remote connectors, end to end through the REAL daemon's HTTP routes, against a
 * strict loopback authorization server + MCP server modelled on the metadata that real public
 * servers published on 2026-12-10 (fetched from their /.well-known endpoints):
 *
 *   - "dcr-public"   Linear / Notion / Sentry / Atlassian: path-suffixed protected-resource
 *                    metadata (RFC 9728), dynamic client registration (RFC 7591) as a public
 *                    client ("none"), PKCE S256, refresh tokens.
 *   - "dcr-secret"   Hugging Face: registration works but the token endpoint only accepts
 *                    client_secret_basic / client_secret_post (no "none").
 *   - "no-dcr"       GitHub (github.com/login/oauth): no registration_endpoint at all.
 *
 * The mock checks what a real server checks: the registered client_id and redirect_uri, the PKCE
 * verifier against the challenge, the RFC 8707 `resource`, single-use codes, expiring access
 * tokens and rotating refresh tokens. The "browser" is a fetch that follows the authorization
 * server's 302 to the daemon's tokenless callback, exactly what the user's browser does.
 *
 * Not covered here (needs a live run on the Mac): a real provider's consent page and its cookies.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { ModelClient } from "../models/index.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets, type ConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

type Profile = "dcr-public" | "dcr-secret" | "no-dcr";
const ORIGIN = "tauri://localhost";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const s256 = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

interface Client {
  id: string;
  secret?: string;
  redirectUris: string[];
}

/** A strict authorization server + MCP resource server on one loopback port. */
function mockProvider(profile: Profile) {
  let base = "";
  const clients = new Map<string, Client>();
  const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; resource: string | null; used: boolean }>();
  const access = new Map<string, { user: string; expiresAt: number }>();
  const refresh = new Map<string, string>(); // refresh token -> user
  const seen = { registrations: 0, grants: [] as string[], rejected: [] as string[], resources: [] as Array<string | null> };
  let n = 0;
  const reject = (why: string, status = 400) => {
    seen.rejected.push(why);
    return Response.json({ error: "invalid_request", error_description: why }, { status });
  };
  const issue = (user: string) => {
    const at = `at-${++n}`;
    const rt = `rt-${n}`;
    access.set(at, { user, expiresAt: Date.now() + 60_000 });
    refresh.set(rt, user);
    return Response.json({ access_token: at, token_type: "Bearer", expires_in: 60, refresh_token: rt });
  };
  const authenticate = (req: Request, form: URLSearchParams): Client | string => {
    const basic = req.headers.get("authorization");
    let id = form.get("client_id");
    let secret = form.get("client_secret");
    if (basic?.startsWith("Basic ")) {
      const [u, p] = Buffer.from(basic.slice(6), "base64").toString().split(":");
      id = decodeURIComponent(u ?? "");
      secret = decodeURIComponent(p ?? "");
    }
    const c = id ? clients.get(id) : undefined;
    if (!c) return "unknown client";
    if (c.secret !== undefined && secret !== c.secret) return "client authentication failed";
    return c;
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      const p = url.pathname;
      if (p === "/.well-known/oauth-protected-resource/mcp") {
        return Response.json({ resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["read"] });
      }
      if (p === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          ...(profile === "no-dcr" ? {} : { registration_endpoint: `${base}/register` }),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: profile === "dcr-secret" ? ["client_secret_basic", "client_secret_post"] : ["client_secret_basic", "none"],
          authorization_response_iss_parameter_supported: true,
        });
      }
      if (p === "/register" && req.method === "POST" && profile !== "no-dcr") {
        seen.registrations++;
        const body = (await req.json()) as { redirect_uris?: string[]; token_endpoint_auth_method?: string };
        if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) return reject("redirect_uris required");
        const id = `client-${seen.registrations}`;
        const c: Client = { id, redirectUris: body.redirect_uris, ...(profile === "dcr-secret" ? { secret: `secret-${id}` } : {}) };
        clients.set(id, c);
        return Response.json(
          {
            ...body,
            client_id: id,
            ...(c.secret ? { client_secret: c.secret, token_endpoint_auth_method: "client_secret_basic" } : { token_endpoint_auth_method: "none" }),
          },
          { status: 201 },
        );
      }
      if (p === "/authorize" && req.method === "GET") {
        // Stands in for the consent page: the user clicks Allow (or Deny when ?deny is set below).
        const q = url.searchParams;
        const c = clients.get(q.get("client_id") ?? "");
        const redirectUri = q.get("redirect_uri") ?? "";
        if (!c) return reject("unknown client");
        if (!c.redirectUris.includes(redirectUri)) return reject("redirect_uri not registered");
        if (q.get("response_type") !== "code") return reject("response_type");
        if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return reject("PKCE S256 required");
        const state = q.get("state");
        if (!state) return reject("state required");
        const back = new URL(redirectUri);
        back.searchParams.set("state", state);
        if (mock.denyNext) {
          mock.denyNext = false;
          back.searchParams.set("error", "access_denied");
        } else {
          const code = `code-${++n}`;
          codes.set(code, { clientId: c.id, redirectUri, challenge: q.get("code_challenge")!, resource: q.get("resource"), used: false });
          seen.resources.push(q.get("resource"));
          back.searchParams.set("code", code);
          back.searchParams.set("iss", base);
        }
        return new Response(null, { status: 302, headers: { location: back.href } });
      }
      if (p === "/token" && req.method === "POST") {
        const form = new URLSearchParams(await req.text());
        const grant = form.get("grant_type") ?? "";
        seen.grants.push(grant);
        const c = authenticate(req, form);
        if (typeof c === "string") return reject(c, 401);
        if (grant === "authorization_code") {
          const entry = codes.get(form.get("code") ?? "");
          if (!entry || entry.used) return reject("invalid code");
          entry.used = true;
          if (entry.clientId !== c.id) return reject("code issued to another client");
          if (form.get("redirect_uri") !== entry.redirectUri) return reject("redirect_uri mismatch");
          if (s256(form.get("code_verifier") ?? "") !== entry.challenge) return reject("PKCE verifier mismatch");
          if (entry.resource !== null && form.get("resource") !== entry.resource) return reject("resource mismatch");
          return issue("lior-test");
        }
        if (grant === "refresh_token") {
          const rt = form.get("refresh_token") ?? "";
          const user = refresh.get(rt);
          if (!user) return Response.json({ error: "invalid_grant" }, { status: 400 });
          refresh.delete(rt); // rotation: each refresh token works once
          return issue(user);
        }
        return reject("unsupported grant");
      }
      if (p === "/mcp") {
        const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
        const a = access.get(token);
        if (!a || a.expiresAt <= Date.now()) {
          return new Response("unauthorized", {
            status: 401,
            headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` },
          });
        }
        if (req.method !== "POST") return new Response(null, { status: 405 });
        const msg = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string } };
        if (msg.id === undefined) return new Response(null, { status: 202 });
        const result =
          msg.method === "initialize"
            ? { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } }
            : msg.method === "tools/list"
              ? { tools: [{ name: "whoami", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }
              : msg.method === "tools/call"
                ? { content: [{ type: "text", text: `you are ${a.user}` }] }
                : {};
        return Response.json({ jsonrpc: "2.0", id: msg.id, result });
      }
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  const mock = {
    url: `${base}/mcp`,
    seen,
    denyNext: false,
    expireAccessTokens: () => {
      for (const a of access.values()) a.expiresAt = 0;
    },
    revokeRefreshTokens: () => refresh.clear(),
  };
  cleanups.push(() => server.stop(true));
  return mock;
}

async function boot(): Promise<{ api: (path: string, init?: RequestInit & { json?: unknown }) => Promise<Response>; secrets: ConnectorSecrets; manager: ConnectorManager }> {
  const err = spyOn(console, "error").mockImplementation(() => {});
  const log = spyOn(console, "log").mockImplementation(() => {});
  const dataDir = mkdtempSync(join(tmpdir(), "connectors-oauth-e2e-"));
  const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER, LLM_PROVIDER: process.env.LLM_PROVIDER };
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.LLM_PROVIDER = "mock";
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir, secrets, claudeDesktopConfigPath: join(dataDir, "none.json") });
  let port = 0;
  const manager = new ConnectorManager({ store, port: () => port, toolsDeadlineMs: 10_000 });
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() {
      yield { type: "done", stopReason: "end", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  };
  const { createBrainProvider } = await import("../providers/brain-provider.js");
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, createBrainProvider({ modelClient: model, connectorToolPort: manager }), undefined, null, {
    connectors: { store, manager },
    openLink: () => {},
  });
  port = server.port!;
  cleanups.push(async () => {
    await server.stop(true);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dataDir, { recursive: true, force: true });
    err.mockRestore();
    log.mockRestore();
  });
  const token = new TokenStore(dataDir).token();
  const api = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    headers.set("origin", ORIGIN);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  };
  return { api, secrets, manager };
}

type View = { id: string; status: string; error?: string; error_kind?: string; checked_at?: number; tools: Array<{ name: string }> };

async function addRemote(api: Awaited<ReturnType<typeof boot>>["api"], url: string): Promise<string> {
  const res = await api("/connectors", { method: "POST", json: { name: "Remote", transport: { type: "http", url } } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { connector: View }).connector.id;
}

async function check(api: Awaited<ReturnType<typeof boot>>["api"], id: string): Promise<View> {
  const res = await api(`/connectors/${id}/check`, { method: "POST" });
  expect(res.status).toBe(200);
  return ((await res.json()) as { connector: View }).connector;
}

/** The user's browser: open the authorization URL, follow the server's 302 to the daemon callback. */
async function browserSignIn(authorizationUrl: string): Promise<{ status: number; page: string }> {
  const consent = await fetch(authorizationUrl, { redirect: "manual" });
  expect(consent.status).toBe(302);
  const callback = consent.headers.get("location")!;
  expect(new URL(callback).pathname).toBe("/connectors/oauth/callback");
  const res = await fetch(callback); // no token, no Origin: a plain browser navigation
  return { status: res.status, page: await res.text() };
}

test("dcr-public (Linear/Notion/Sentry/Atlassian): needs sign-in → start → consent → callback → ready → tools work → expired token refreshes → revoked ⇒ needs sign-in again", async () => {
  const mock = mockProvider("dcr-public");
  const { api, secrets } = await boot();
  const id = await addRemote(api, mock.url);

  const before = await check(api, id);
  expect(before).toMatchObject({ status: "needs_auth", error_kind: "auth" });
  expect(typeof before.checked_at).toBe("number");
  expect(mock.seen.registrations).toBe(0); // a background connect never registers or opens a flow

  const start = await api(`/connectors/${id}/oauth/start`, { method: "POST" });
  expect(start.status).toBe(200);
  const { authorization_url } = (await start.json()) as { authorization_url: string };
  expect(mock.seen.registrations).toBe(1);
  const signIn = await browserSignIn(authorization_url);
  expect(signIn).toMatchObject({ status: 200 });
  expect(signIn.page).toContain("Signed in");
  expect(mock.seen.rejected).toEqual([]); // PKCE, redirect_uri, client and resource all checked out
  expect(mock.seen.resources).toEqual([mock.url]); // RFC 8707 resource sent
  const stored = JSON.parse(secrets.get(`connector.${id}.oauth`)!) as { tokens: { access_token: string; refresh_token: string } };
  expect(stored.tokens.refresh_token).toMatch(/^rt-/);

  const after = await check(api, id);
  expect(after).toMatchObject({ status: "ready" });
  expect(after.error_kind).toBeUndefined();
  expect(after.tools.map((t) => t.name)).toEqual(["whoami"]);
  const call = () => api("/connectors/apps/call", { method: "POST", json: { connector_id: id, tool_name: "whoami", arguments: {} } });
  const first = await call();
  expect(first.status).toBe(200);
  expect(JSON.stringify(await first.json())).toContain("you are lior-test");

  // The access token expires: the next call refreshes once (rotating the refresh token) and works.
  mock.expireAccessTokens();
  const refreshed = await call();
  expect(refreshed.status).toBe(200);
  expect(mock.seen.grants.filter((g) => g === "refresh_token")).toHaveLength(1);
  const rotated = JSON.parse(secrets.get(`connector.${id}.oauth`)!) as { tokens: { access_token: string; refresh_token: string } };
  expect(rotated.tokens.access_token).not.toBe(stored.tokens.access_token);
  expect(rotated.tokens.refresh_token).not.toBe(stored.tokens.refresh_token);

  // Signed out on the provider's side: the refresh fails, the connector asks for sign-in again.
  mock.expireAccessTokens();
  mock.revokeRefreshTokens();
  expect((await call()).status).toBe(502);
  expect(await check(api, id)).toMatchObject({ status: "needs_auth", error_kind: "auth" });
});

test("dcr-secret (Hugging Face shape): a server that only accepts confidential clients still signs in", async () => {
  const mock = mockProvider("dcr-secret");
  const { api } = await boot();
  const id = await addRemote(api, mock.url);
  await check(api, id);
  const start = await api(`/connectors/${id}/oauth/start`, { method: "POST" });
  expect(start.status).toBe(200);
  const signIn = await browserSignIn(((await start.json()) as { authorization_url: string }).authorization_url);
  expect(signIn.status).toBe(200);
  expect(mock.seen.rejected).toEqual([]);
  expect(await check(api, id)).toMatchObject({ status: "ready" });
});

test("no-dcr (GitHub shape): oauth/start is 409 oauth_unsupported with a message that says to use a token", async () => {
  const mock = mockProvider("no-dcr");
  const { api } = await boot();
  const id = await addRemote(api, mock.url);
  expect(await check(api, id)).toMatchObject({ status: "needs_auth" });
  const start = await api(`/connectors/${id}/oauth/start`, { method: "POST" });
  expect(start.status).toBe(409);
  const body = (await start.json()) as { error: string; message: string };
  expect(body.error).toBe("oauth_unsupported");
  expect(body.message).toContain("access token");
});

test("the user clicks Deny on the consent page: the callback says cancelled, the flow is spent, the connector still needs sign-in", async () => {
  const mock = mockProvider("dcr-public");
  const { api } = await boot();
  const id = await addRemote(api, mock.url);
  await check(api, id);
  const start = await api(`/connectors/${id}/oauth/start`, { method: "POST" });
  const { authorization_url } = (await start.json()) as { authorization_url: string };
  mock.denyNext = true;
  const consent = await fetch(authorization_url, { redirect: "manual" });
  const callback = new URL(consent.headers.get("location")!);
  const denied = await fetch(callback);
  expect(denied.status).toBe(400);
  expect(await denied.text()).toContain("cancelled");
  // The same state can no longer be redeemed, even with a code the server would accept.
  const allowed = await fetch(authorization_url, { redirect: "manual" });
  const redeem = new URL(allowed.headers.get("location")!);
  expect(redeem.searchParams.get("state")).toBe(callback.searchParams.get("state"));
  expect(redeem.searchParams.has("code")).toBe(true);
  expect((await fetch(redeem)).status).toBe(400);
  expect(mock.seen.grants).toEqual([]);
  expect(await check(api, id)).toMatchObject({ status: "needs_auth" });
});

test("Check again while the user is on the consent page does not break the sign-in", async () => {
  const mock = mockProvider("dcr-public");
  const { api } = await boot();
  const id = await addRemote(api, mock.url);
  await check(api, id);
  const start = await api(`/connectors/${id}/oauth/start`, { method: "POST" });
  const { authorization_url } = (await start.json()) as { authorization_url: string };
  expect(await check(api, id)).toMatchObject({ status: "needs_auth" }); // clicked while signing in
  const signIn = await browserSignIn(authorization_url);
  expect(signIn.status).toBe(200);
  expect(await check(api, id)).toMatchObject({ status: "ready" });
});

test("a refused key or token in a header (a GitHub PAT, an X-API-Key) is error key_rejected, not needs_auth / Sign in", async () => {
  const mock = mockProvider("no-dcr");
  const { api } = await boot();
  const res = await api("/connectors", {
    method: "POST",
    json: { name: "Remote", transport: { type: "http", url: mock.url, headers: { Authorization: "Bearer test-revoked-token" } } },
  });
  const id = ((await res.json()) as { connector: View }).connector.id;
  const v = await check(api, id);
  expect(v).toMatchObject({ status: "error", error_kind: "key_rejected" });
  const list = (await (await api("/connectors")).json()) as { connectors: Array<View & { transport: { oauth?: boolean } }> };
  expect(list.connectors[0]!.status).not.toBe("needs_auth");
});

test("a refused X-API-Key header is key_rejected too", async () => {
  const mock = mockProvider("dcr-public");
  const { api } = await boot();
  const res = await api("/connectors", { method: "POST", json: { name: "Keyed", transport: { type: "http", url: mock.url, headers: { "X-API-Key": "test-revoked-key" } } } });
  const id = ((await res.json()) as { connector: View }).connector.id;
  expect(await check(api, id)).toMatchObject({ status: "error", error_kind: "key_rejected" });
});

test("a 401 on an OAuth server for a connector with only a non-credential header (X-Workspace-Id) is still needs_auth with Sign in", async () => {
  const mock = mockProvider("dcr-public");
  const { api } = await boot();
  const res = await api("/connectors", { method: "POST", json: { name: "Ws", transport: { type: "http", url: mock.url, headers: { "X-Workspace-Id": "ws-1" } } } });
  const id = ((await res.json()) as { connector: View }).connector.id;
  expect(await check(api, id)).toMatchObject({ status: "needs_auth", error_kind: "auth" });
});
