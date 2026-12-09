/**
 * /connectors HTTP surface (Phase 3a spec D6; shared contract with the overlay).
 *
 * index.ts applies the Host guard (127.0.0.1:<port> | localhost:<port>) before calling this.
 * Here: every route except the OAuth callback requires the bearer token (same TokenStore as
 * /memory), an allowlisted Origin when one is sent, and gets the /memory CORS reflection.
 * The callback is tokenless (a browser redirect cannot carry one) and is instead bound to a
 * pending one-time `state` (10 min TTL, single use); it renders a constant page.
 * Every JSON body is zod-parsed; errors are `{ error, message? }`. No secret is ever returned.
 */
import { z } from "zod";
import { isOriginAllowed } from "../origin.js";
import type { TokenStore } from "../memory/token-store.js";
import type { ConnectorManager } from "./manager.js";
import { effectivePolicy } from "./manager.js";
import { OAUTH_CALLBACK_PATH } from "./oauth.js";
import type { ConnectorStore } from "./store.js";
import { AddConnectorBody, CONNECTOR_ID_RE, PatchConnectorBody } from "./types.js";

export type OpenLinkFn = (url: string) => void;

/** Opens an http(s) URL in the default browser: argument array, no shell. */
export const openLinkMacOS: OpenLinkFn = (url) => {
  try {
    Bun.spawn(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" });
  } catch (err: unknown) {
    console.error("[connectors] open failed:", err instanceof Error ? err.message : String(err));
  }
};

export interface ConnectorsHttpDeps {
  tokenStore: TokenStore;
  store: ConnectorStore;
  manager: ConnectorManager;
  openLink: OpenLinkFn;
}

const MAX_BODY_BYTES = 1024 * 1024;
const CORS_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";
const CORS_ALLOW_HEADERS = "authorization, content-type";

const CALLBACK_OK_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Agentic Engine</title></head>" +
  "<body><p>Signed in. You can close this tab.</p></body></html>";
const CALLBACK_FAIL_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Agentic Engine</title></head>" +
  "<body><p>Sign-in did not complete. You can close this tab and try again from the Engine.</p></body></html>";

const ImportBody = z.object({ confirm: z.boolean(), names: z.array(z.string().min(1).max(100)).max(200).optional() });
const AppsCallBody = z.object({
  connector_id: z.string().regex(CONNECTOR_ID_RE),
  tool_name: z.string().min(1).max(128),
  arguments: z.record(z.unknown()),
});
const OpenLinkBody = z.object({ url: z.string().min(1).max(8192) });

function corsHeaders(origin: string | null): Record<string, string> {
  return isOriginAllowed(origin) ? { "access-control-allow-origin": origin as string, vary: "Origin" } : {};
}

function err(status: number, error: string, message?: string): Response {
  return Response.json(message ? { error, message } : { error }, { status });
}

async function readJson(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY_BYTES) return { ok: false, res: err(413, "too_large") };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return { ok: false, res: err(413, "too_large") };
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, res: err(400, "bad_body", "body is not JSON") };
  }
}

function html(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function handleConnectorsHttp(req: Request, url: URL, deps: ConnectorsHttpDeps): Promise<Response> {
  // OAuth callback: tokenless, state-checked (D2). Constant pages only.
  if (url.pathname === OAUTH_CALLBACK_PATH) {
    if (req.method !== "GET") return err(405, "method_not_allowed");
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (!state || !code || state.length > 512 || code.length > 4096) return html(CALLBACK_FAIL_HTML, 400);
    const iss = url.searchParams.get("iss") ?? undefined;
    const ok = await deps.manager.finishOAuth(state, code, iss);
    return html(ok ? CALLBACK_OK_HTML : CALLBACK_FAIL_HTML, ok ? 200 : 400);
  }

  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return err(403, "forbidden_origin");

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin),
        "access-control-allow-methods": CORS_METHODS,
        "access-control-allow-headers": CORS_ALLOW_HEADERS,
        "access-control-max-age": "600",
      },
    });
  }

  let res: Response;
  if (!deps.tokenStore.verify(req.headers.get("authorization"))) {
    // Never log the credential; path + reason only.
    console.error("[connectors-http] rejected:", { path: url.pathname, reason: "bad-or-missing-token" });
    res = err(401, "unauthorized");
  } else {
    res = await route(req, url, deps);
  }
  for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
  return res;
}

async function route(req: Request, url: URL, deps: ConnectorsHttpDeps): Promise<Response> {
  const { store, manager } = deps;
  const p = url.pathname;
  const m = req.method;

  if (p === "/connectors" && m === "GET") {
    const records = store.list();
    for (const r of records) if (r.enabled && manager.status(r.id).status === "idle") manager.kick(r.id);
    return Response.json({ connectors: records.map((r) => manager.view(r)) });
  }

  if (p === "/connectors" && m === "POST") {
    const body = await readJson(req);
    if (!body.ok) return body.res;
    const parsed = AddConnectorBody.safeParse(body.value);
    if (!parsed.success) return err(400, "bad_body", parsed.error.issues[0]?.message);
    const added = await store.add(parsed.data);
    if (!added.ok) return err(added.error === "bad_request" ? 400 : 500, added.error, added.message);
    manager.kick(added.record.id);
    return Response.json({ connector: manager.view(added.record) }, { status: 201 });
  }

  if (p === "/connectors/import/claude-desktop" && m === "POST") {
    const body = await readJson(req);
    if (!body.ok) return body.res;
    const parsed = ImportBody.safeParse(body.value);
    if (!parsed.success) return err(400, "bad_body", parsed.error.issues[0]?.message);
    if (!parsed.data.confirm) {
      const r = store.previewClaudeDesktop();
      return r.ok ? Response.json({ candidates: r.candidates }) : err(404, "not_found");
    }
    const r = await store.importClaudeDesktop(parsed.data.names);
    return r.ok ? Response.json({ imported: r.imported, skipped: r.skipped }) : err(404, "not_found");
  }

  if (p === "/connectors/apps/call" && m === "POST") {
    const body = await readJson(req);
    if (!body.ok) return body.res;
    const parsed = AppsCallBody.safeParse(body.value);
    if (!parsed.success) return err(400, "bad_body", parsed.error.issues[0]?.message);
    return appsCall(parsed.data, deps);
  }

  if (p === "/connectors/open-link" && m === "POST") {
    const body = await readJson(req);
    if (!body.ok) return body.res;
    const parsed = OpenLinkBody.safeParse(body.value);
    if (!parsed.success) return err(400, "bad_body");
    let u: URL;
    try {
      u = new URL(parsed.data.url);
    } catch {
      return err(400, "bad_url");
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return err(400, "bad_url", "only http and https links open");
    deps.openLink(u.href);
    return new Response(null, { status: 204 });
  }

  const oauthStart = p.match(/^\/connectors\/([a-z0-9-]{1,24})\/oauth\/start$/);
  if (oauthStart && m === "POST") {
    const r = await manager.startOAuth(oauthStart[1]!);
    if (r.ok) return Response.json({ authorization_url: r.authorization_url });
    if (r.error === "not_found") return err(404, "not_found");
    if (r.error === "not_oauth" || r.error === "already_authorized") return err(409, r.error);
    return err(502, "oauth_failed");
  }

  const one = p.match(/^\/connectors\/([^/]+)$/);
  if (one) {
    const id = one[1]!;
    if (!CONNECTOR_ID_RE.test(id) || !store.get(id)) return err(404, "not_found");
    if (m === "PATCH") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const parsed = PatchConnectorBody.safeParse(body.value);
      if (!parsed.success) return err(400, "bad_body", parsed.error.issues[0]?.message);
      const rec = store.update(id, parsed.data);
      if (!rec) return err(404, "not_found");
      if (parsed.data.enabled === false) await manager.disconnect(id);
      if (parsed.data.enabled === true) manager.kick(id);
      return Response.json({ connector: manager.view(rec) });
    }
    if (m === "DELETE") {
      await manager.disconnect(id);
      await store.remove(id);
      return new Response(null, { status: 204 });
    }
  }

  return err(404, "not_found");
}

/** D4 call route: the tool must belong to that connector and its policy must be `auto` NOW. */
async function appsCall(body: z.infer<typeof AppsCallBody>, deps: ConnectorsHttpDeps): Promise<Response> {
  const { store, manager } = deps;
  const rec = store.get(body.connector_id);
  if (!rec) return err(404, "not_found");
  if (!rec.enabled) return err(403, "not_allowed", "this connector is turned off in Settings → Connectors");
  if (!(await manager.ensureConnected(rec.id))) return err(502, "call_failed", manager.status(rec.id).error);
  const tool = manager.cachedTools(rec.id)?.find((t) => t.name === body.tool_name);
  if (!tool) return err(404, "not_found");
  const policy = effectivePolicy(rec, tool);
  if (policy !== "auto") {
    return err(403, "not_allowed", `the user has not allowed ${tool.name} yet; allow it in Settings → Connectors`);
  }
  try {
    const result = await manager.callTool(rec.id, tool.name, body.arguments);
    return Response.json({ result });
  } catch (e: unknown) {
    console.error(`[connectors-http] ${rec.id}/${tool.name} app call failed:`, e instanceof Error ? e.message.slice(0, 200) : String(e));
    return err(502, "call_failed");
  }
}
