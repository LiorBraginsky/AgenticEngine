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
import { preflightResponse, withCors } from "../../src/cors.js";
import { isOriginAllowed } from "../../src/origin.js";
import type { TokenStore } from "../memory/token-store.js";
import { boundAppToolResult } from "./connector-plane.js";
import { APPROVE_ALWAYS_TOOL, APPROVE_TOOL, DENY_TOOL } from "./approval-card.js";
import type { ConnectorManager } from "./manager.js";
import { APP_CALL_DEADLINE_MS } from "./manager.js";
import { ENGINE_CONNECTOR_ID } from "./naming.js";
import { OAUTH_CALLBACK_PATH } from "./oauth.js";
import type { ConnectorStore } from "./store.js";
import { CATALOG, CatalogAddBody, buildCatalogConnector, catalogView, findCatalogEntry } from "./catalog.js";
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
const OAUTH_START_RE = /^\/connectors\/([^/]+)\/oauth\/start$/;
/** Worst case of POST /connectors/:id/check. The overlay's CHECK_TIMEOUT_MS must stay above it. */
export const CHECK_DEADLINE_MS = 20_000;
const CHECK_RE = /^\/connectors\/([^/]+)\/check$/;
const CATALOG_ADD_RE = /^\/connectors\/catalog\/([a-z0-9-]{1,24})\/add$/;
/** Catalog entries being added right now: a double click cannot add the same entry twice. */
const catalogAddsInFlight = new Set<string>();

const CALLBACK_OK_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Agentic Engine</title></head>" +
  "<body><p>Signed in. You can close this tab.</p></body></html>";
const CALLBACK_FAIL_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Agentic Engine</title></head>" +
  "<body><p>Sign-in did not complete. You can close this tab and try again from the Engine.</p></body></html>";

const CALLBACK_CANCELLED_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Agentic Engine</title></head>" +
  "<body><p>Sign-in was cancelled. You can close this tab.</p></body></html>";

const ImportBody = z.object({ confirm: z.boolean(), names: z.array(z.string().min(1).max(100)).max(200).optional() });
const AppsCallBody = z.object({
  connector_id: z.string().regex(CONNECTOR_ID_RE),
  tool_name: z.string().min(1).max(128),
  arguments: z.record(z.unknown()),
});
const OpenLinkBody = z.object({ url: z.string().min(1).max(8192) });
const ApprovalArgs = z.object({ approval_id: z.string().uuid() }).strict();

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

/** Read a JSON body and zod-parse it; any failure is a ready-to-return 400/413 response. */
async function parseBody<S extends z.ZodTypeAny>(
  req: Request,
  schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
  const body = await readJson(req);
  if (!body.ok) return body;
  const parsed = schema.safeParse(body.value);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, res: err(400, "bad_body", parsed.error.issues[0]?.message) };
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
    if (url.searchParams.has("error") && state && state.length <= 512) {
      // The user declined (or the server refused) on the sign-in page: end that flow.
      deps.manager.cancelOAuth(state);
      return html(CALLBACK_CANCELLED_HTML, 400);
    }
    const code = url.searchParams.get("code");
    if (!state || !code || state.length > 512 || code.length > 4096) return html(CALLBACK_FAIL_HTML, 400);
    const iss = url.searchParams.get("iss") ?? undefined;
    const ok = await deps.manager.finishOAuth(state, code, iss);
    return html(ok ? CALLBACK_OK_HTML : CALLBACK_FAIL_HTML, ok ? 200 : 400);
  }

  const origin = req.headers.get("origin");
  if (origin !== null && !isOriginAllowed(origin)) return err(403, "forbidden_origin");

  if (req.method === "OPTIONS") return preflightResponse(origin, CORS_METHODS);

  let res: Response;
  if (!deps.tokenStore.verify(req.headers.get("authorization"))) {
    // Never log the credential; path + reason only.
    console.error("[connectors-http] rejected:", { path: url.pathname, reason: "bad-or-missing-token" });
    res = err(401, "unauthorized");
  } else {
    res = await route(req, url, deps);
  }
  return withCors(res, origin);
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
    const parsed = await parseBody(req, AddConnectorBody);
    if (!parsed.ok) return parsed.res;
    const added = await store.add(parsed.data);
    if (!added.ok) return err(added.error === "bad_request" ? 400 : 500, added.error, added.message);
    manager.kick(added.record.id);
    return Response.json({ connector: manager.view(added.record) }, { status: 201 });
  }

  if (p === "/connectors/import/claude-desktop" && m === "POST") {
    const parsed = await parseBody(req, ImportBody);
    if (!parsed.ok) return parsed.res;
    if (!parsed.data.confirm) {
      const r = store.previewClaudeDesktop();
      return r.ok ? Response.json({ candidates: r.candidates }) : err(404, "not_found");
    }
    const r = await store.importClaudeDesktop(parsed.data.names);
    return r.ok ? Response.json({ imported: r.imported, skipped: r.skipped }) : err(404, "not_found");
  }

  if (p === "/connectors/apps/call" && m === "POST") {
    const parsed = await parseBody(req, AppsCallBody);
    if (!parsed.ok) return parsed.res;
    return appsCall(parsed.data, deps);
  }

  if (p === "/connectors/open-link" && m === "POST") {
    const parsed = await parseBody(req, OpenLinkBody);
    if (!parsed.ok) return parsed.res;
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

  // Curated catalog: list, and add an entry as a normal connector (store.add → Keychain).
  if (p === "/connectors/catalog" && m === "GET") {
    const records = store.list();
    return Response.json({ catalog: CATALOG.map((e) => catalogView(e, records.find((r) => r.name === e.name)?.id ?? null)) });
  }
  const catalogAdd = p.match(CATALOG_ADD_RE);
  if (catalogAdd && m === "POST") {
    const entry = findCatalogEntry(catalogAdd[1]!);
    if (!entry) return err(404, "not_found");
    const parsed = await parseBody(req, CatalogAddBody);
    if (!parsed.ok) return parsed.res;
    if (catalogAddsInFlight.has(entry.id) || store.list().some((r) => r.name === entry.name)) {
      return err(409, "already_added", `${entry.name} is already in your connectors`);
    }
    const built = buildCatalogConnector(entry, parsed.data);
    if (!built.ok) return err(400, "bad_request", built.message);
    catalogAddsInFlight.add(entry.id);
    try {
      // An explicit click on one entry: it starts enabled (unlike a bulk import).
      const added = await store.add(built.body, "manual", true);
      if (!added.ok) return err(added.error === "bad_request" ? 400 : 500, added.error, added.message);
      manager.kick(added.record.id);
      return Response.json({ connector: manager.view(added.record) }, { status: 201 });
    } finally {
      catalogAddsInFlight.delete(entry.id);
    }
  }

  const oauthStart = p.match(OAUTH_START_RE);
  if (oauthStart && m === "POST") {
    if (!CONNECTOR_ID_RE.test(oauthStart[1]!)) return err(404, "not_found");
    const r = await manager.startOAuth(oauthStart[1]!);
    if (r.ok) return Response.json({ authorization_url: r.authorization_url });
    if (r.error === "not_found") return err(404, "not_found");
    if (r.error === "not_oauth" || r.error === "already_authorized") return err(409, r.error);
    if (r.error === "unsupported") return err(409, "oauth_unsupported", r.message);
    return err(502, "oauth_failed", r.message);
  }

  const check = p.match(CHECK_RE);
  if (check && m === "POST") {
    const id = check[1]!;
    if (!CONNECTOR_ID_RE.test(id) || !store.get(id)) return err(404, "not_found");
    // Reply within CHECK_DEADLINE_MS; a slower connect keeps going and the view says "connecting".
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([manager.check(id), new Promise<void>((resolve) => { timer = setTimeout(resolve, CHECK_DEADLINE_MS); })]);
    clearTimeout(timer);
    const rec = store.get(id);
    return rec ? Response.json({ connector: manager.view(rec) }) : err(404, "not_found");
  }

  const one = p.match(/^\/connectors\/([^/]+)$/);
  if (one) {
    const id = one[1]!;
    if (!CONNECTOR_ID_RE.test(id) || !store.get(id)) return err(404, "not_found");
    if (m === "PATCH") {
      const parsed = await parseBody(req, PatchConnectorBody);
      if (!parsed.ok) return parsed.res;
      const rec = store.update(id, parsed.data);
      if (!rec) return err(404, "not_found");
      if (parsed.data.enabled === false) await manager.disconnect(id);
      if (parsed.data.enabled === true) manager.kick(id);
      return Response.json({ connector: manager.view(rec) });
    }
    if (m === "DELETE") {
      // Record first, then the connection: a connect racing this DELETE sees the record gone and
      // closes what it opened (manager.connect's superseded check), so no child is orphaned.
      const removed = store.remove(id); // drops the record synchronously; Keychain cleanup follows
      await manager.disconnect(id);
      await removed;
      return new Response(null, { status: 204 });
    }
  }

  return err(404, "not_found");
}

/**
 * D4 call route: the tool must belong to that connector and its policy must be `auto` NOW.
 * Connector "engine" is the Engine's own approval card (ADR-0022 §5), handled by engineCall.
 */
async function appsCall(body: z.infer<typeof AppsCallBody>, deps: ConnectorsHttpDeps): Promise<Response> {
  if (body.connector_id === ENGINE_CONNECTOR_ID) return engineCall(body, deps);
  const r = await deps.manager.callChecked(body.connector_id, body.tool_name, body.arguments, {
    allowAsk: false,
    deadlineMs: APP_CALL_DEADLINE_MS,
  });
  if (r.ok) return Response.json({ result: r.result });
  if (r.error === "not_found") return err(404, "not_found");
  if (r.error === "not_allowed") return err(403, "not_allowed", r.message);
  // The connector's own error text stays in the daemon log (callChecked logs it).
  return err(502, "call_failed");
}

export const ALWAYS_SAVED_NOTE = "Always allowed. Change it in Settings → Connectors.";
export const ALWAYS_NOT_SAVED_NOTE = "Done once. Always allow could not be saved.";

function isToolError(result: unknown): boolean {
  return result !== null && typeof result === "object" && (result as { isError?: unknown }).isError === true;
}

/** Put the Engine's own note first in a bounded tool result, so the card shows it before any cut. */
function withLeadingNote(result: unknown, note: string): unknown {
  const r = result !== null && typeof result === "object" ? (result as { content?: unknown }) : {};
  const content = Array.isArray(r.content) ? r.content : [];
  return { ...r, content: [{ type: "text", text: note }, ...content] };
}

/**
 * The approval card's buttons. `approve_always` behaves exactly like `approve` and, only when the
 * call ran without a tool error, also saves `auto` for that tool (spec approval-always-allow.md).
 * `approve` runs the ORIGINAL pending call (connector, tool and
 * arguments as the model asked, re-checked now: enabled, still its tool, policy ask or auto,
 * never off); `deny` drops it. Single use: the approval is taken before anything runs, so a
 * double click cannot run it twice. Unknown or expired id → 404. The connector was removed and
 * added again since the ask (another record instance) → 409 expired, nothing runs.
 */
async function engineCall(body: z.infer<typeof AppsCallBody>, deps: ConnectorsHttpDeps): Promise<Response> {
  const gate = deps.manager.approvals;
  const always = body.tool_name === APPROVE_ALWAYS_TOOL;
  if (body.tool_name !== APPROVE_TOOL && body.tool_name !== DENY_TOOL && !always) return err(404, "not_found");
  const args = ApprovalArgs.safeParse(body.arguments);
  if (!args.success) return err(400, "bad_body", "approval_id must be a UUID");
  const approval = gate.pending.take(args.data.approval_id);
  if (!approval) return err(404, "not_found", "this approval has expired or was already answered");
  if (body.tool_name === DENY_TOOL) {
    console.log(`[connectors] approval declined on the card: ${approval.connectorId}/${approval.toolName}`);
    return Response.json({ result: { content: [{ type: "text", text: "Cancelled. Nothing ran." }] } });
  }
  console.log(`[connectors] approval granted on the card: ${approval.connectorId}/${approval.toolName}`);
  const r = await gate.run(approval, APP_CALL_DEADLINE_MS);
  if (r.ok && always && !isToolError(r.result)) {
    // Saved only after the call ran and the tool did not report an error: whatever blocked or
    // failed the call blocks the save too (spec). A tool error is shown as is, nothing saved.
    const saved = deps.manager.allowAlways(approval);
    return Response.json({ result: withLeadingNote(boundAppToolResult(r.result), saved ? ALWAYS_SAVED_NOTE : ALWAYS_NOT_SAVED_NOTE) });
  }
  if (r.ok) return Response.json({ result: boundAppToolResult(r.result) });
  if (r.error === "expired") return err(409, "expired", r.message);
  if (r.error === "not_found") return err(404, "not_found", r.message);
  if (r.error === "not_allowed") return err(403, "not_allowed", r.message);
  return err(502, "call_failed", "the action did not run successfully");
}
