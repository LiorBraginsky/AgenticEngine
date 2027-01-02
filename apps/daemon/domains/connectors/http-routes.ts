import { z } from "zod";
import { z as zod4 } from "zod4";
import { readJsonBody, startProcess, type HttpSurfaceBinding } from "@agentic/kernel";
import { boundAppToolResult } from "./results.js";
import { APPROVE_ALWAYS_TOOL, APPROVE_TOOL, DENY_TOOL, STOP_WORK_TOOL, WORK_STATE_TOOL } from "./approval-card.js";
import type { ConnectorManager } from "./manager.js";
import { APP_CALL_DEADLINE_MS } from "./manager.js";
import { ENGINE_CONNECTOR_ID } from "./naming.js";
import type { ConnectorStore, ImportError } from "./store.js";
import { addedFrom } from "./origin.js";
import { CATALOG, CatalogAddBody, buildCatalogConnector, catalogView, findCatalogEntry } from "./catalog.js";
import { AddConnectorBody, CONNECTOR_ID_RE, PatchConnectorBody } from "./types.js";
import { zod3Issues } from "./zod3-compat.js";

export type OpenLinkFn = (url: string) => void;

export const openLinkMacOS: OpenLinkFn = (url) => {
  try {
    startProcess(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" });
  } catch (err: unknown) {
    console.error("[connectors] open failed:", err instanceof Error ? err.message : String(err));
  }
};

export interface ConnectorsHttpDeps {
  store: ConnectorStore;
  manager: ConnectorManager;
  openLink: OpenLinkFn;
}

const ConnectorChangeBody = PatchConnectorBody.extend({ default_tools: zod4.array(zod4.string()).max(1000).optional() });
const MAX_BODY_BYTES = 1024 * 1024;
export const CHECK_DEADLINE_MS = 20_000;
const catalogAddsInFlight = new Set<string>();

const CALLBACK_OK_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Engine</title></head>" +
  "<body><p>Signed in. You can close this tab.</p></body></html>";
const CALLBACK_FAIL_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Engine</title></head>" +
  "<body><p>Sign-in did not complete. You can close this tab and try again from Engine.</p></body></html>";

const CALLBACK_CANCELLED_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Engine</title></head>" +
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

interface BodySchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: { issues: readonly { message: string }[] } };
}

async function parseBody<T>(
  req: Request,
  schema: BodySchema<T>,
): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
  if (!read.ok) return { ok: false, res: read.error === "too_large" ? err(413, "too_large") : err(400, "bad_body", "body is not JSON") };
  const parsed = schema.safeParse(read.body);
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

const notFound = (): Response => err(404, "not_found");

const importFailure = (error: ImportError): Response =>
  error === "not_found" ? notFound() : err(409, "config_unreadable", "The Claude Desktop configuration could not be read. Check claude_desktop_config.json for mistakes.");

const storedId = (deps: ConnectorsHttpDeps, id: string | undefined): string | undefined =>
  id !== undefined && CONNECTOR_ID_RE.test(id) && deps.store.get(id) ? id : undefined;

export function connectorsRoutes(deps: ConnectorsHttpDeps): HttpSurfaceBinding<"connectors"> {
  const { store, manager } = deps;
  return {
    routes: {
      "connectors.oauth-callback": async (_req, { url }) => {
        const state = url.searchParams.get("state");
        if (url.searchParams.has("error") && state && state.length <= 512) {
          manager.cancelOAuth(state);
          return html(CALLBACK_CANCELLED_HTML, 400);
        }
        const code = url.searchParams.get("code");
        if (!state || !code || state.length > 512 || code.length > 4096) return html(CALLBACK_FAIL_HTML, 400);
        const iss = url.searchParams.get("iss") ?? undefined;
        const ok = await manager.finishOAuth(state, code, iss);
        return html(ok ? CALLBACK_OK_HTML : CALLBACK_FAIL_HTML, ok ? 200 : 400);
      },
      "connectors.list": () => {
        const records = store.list();
        for (const r of records) if (r.enabled && manager.status(r.id).status === "idle") manager.kick(r.id);
        return Response.json({ connectors: records.map((r) => manager.view(r)) });
      },
      "connectors.add": async (req) => {
        const parsed = await parseBody(req, zod3Issues(AddConnectorBody));
        if (!parsed.ok) return parsed.res;
        const added = await store.add(parsed.data);
        if (!added.ok) return err(added.error === "bad_request" ? 400 : 500, added.error, added.message);
        manager.kick(added.record.id);
        return Response.json({ connector: manager.view(added.record) }, { status: 201 });
      },
      "connectors.import": async (req) => {
        const parsed = await parseBody(req, ImportBody);
        if (!parsed.ok) return parsed.res;
        if (!parsed.data.confirm) {
          const r = store.previewClaudeDesktop();
          return r.ok ? Response.json({ candidates: r.candidates }) : importFailure(r.error);
        }
        const r = await store.importClaudeDesktop(parsed.data.names);
        return r.ok ? Response.json({ imported: r.imported, skipped: r.skipped }) : importFailure(r.error);
      },
      "connectors.apps-call": async (req) => {
        const parsed = await parseBody(req, AppsCallBody);
        if (!parsed.ok) return parsed.res;
        return appsCall(parsed.data, deps);
      },
      "connectors.open-link": async (req) => {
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
      },
      "connectors.catalog": () => {
        const records = store.list();
        return Response.json({ catalog: CATALOG.map((e) => catalogView(e, records.find((r) => addedFrom(r, CATALOG)?.id === e.id)?.id ?? null)) });
      },
      "connectors.catalog-add": async (req, { params }) => {
        const entry = findCatalogEntry(params.entry ?? "");
        if (!entry) return notFound();
        const parsed = await parseBody(req, CatalogAddBody);
        if (!parsed.ok) return parsed.res;
        if (catalogAddsInFlight.has(entry.id) || store.list().some((r) => addedFrom(r, CATALOG)?.id === entry.id)) {
          return err(409, "already_added", `${entry.name} is already in your connectors`);
        }
        const built = buildCatalogConnector(entry, parsed.data);
        if (!built.ok) return err(400, "bad_request", built.message);
        catalogAddsInFlight.add(entry.id);
        try {
          const added = await store.add(built.body, "manual", true);
          if (!added.ok) return err(added.error === "bad_request" ? 400 : 500, added.error, added.message);
          manager.kick(added.record.id);
          return Response.json({ connector: manager.view(added.record) }, { status: 201 });
        } finally {
          catalogAddsInFlight.delete(entry.id);
        }
      },
      "connectors.oauth-start": async (_req, { params }) => {
        const id = params.id ?? "";
        if (!CONNECTOR_ID_RE.test(id)) return notFound();
        const r = await manager.startOAuth(id);
        if (r.ok) return Response.json({ authorization_url: r.authorization_url });
        if (r.error === "not_found") return notFound();
        if (r.error === "not_oauth" || r.error === "already_authorized") return err(409, r.error);
        if (r.error === "unsupported") return err(409, "oauth_unsupported", r.message);
        return err(502, "oauth_failed", r.message);
      },
      "connectors.check": async (_req, { params }) => {
        const id = storedId(deps, params.id);
        if (id === undefined) return notFound();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([manager.check(id), new Promise<void>((resolve) => { timer = setTimeout(resolve, CHECK_DEADLINE_MS); })]);
        clearTimeout(timer);
        const rec = store.get(id);
        return rec ? Response.json({ connector: manager.view(rec) }) : notFound();
      },
      "connectors.update": async (req, { params }) => {
        const id = storedId(deps, params.id);
        if (id === undefined) return notFound();
        const parsed = await parseBody(req, zod3Issues(ConnectorChangeBody));
        if (!parsed.ok) return parsed.res;
        const rec = store.update(id, parsed.data);
        if (!rec) return notFound();
        if (parsed.data.enabled === false) {
          const closed = manager.disconnect(id);
          manager.approvals.turnedOff(id);
          await closed;
        }
        if (parsed.data.enabled === true) manager.kick(id);
        return Response.json({ connector: manager.view(rec) });
      },
      "connectors.remove": async (_req, { params }) => {
        const id = storedId(deps, params.id);
        if (id === undefined) return notFound();
        manager.approvals.turnedOff(id);
        await Promise.all([store.remove(id), manager.disconnect(id)]);
        return new Response(null, { status: 204 });
      },
    },
    fallback: () => notFound(),
  };
}

async function appsCall(body: z.infer<typeof AppsCallBody>, deps: ConnectorsHttpDeps): Promise<Response> {
  if (body.connector_id === ENGINE_CONNECTOR_ID) return engineCall(body, deps);
  const r = await deps.manager.callChecked(body.connector_id, body.tool_name, body.arguments, {
    allowAsk: false,
    deadlineMs: APP_CALL_DEADLINE_MS,
  });
  if (r.ok) return Response.json({ result: r.result });
  if (r.error === "not_found") return err(404, "not_found");
  if (r.error === "not_allowed") return err(403, "not_allowed", r.message);
  return err(502, "call_failed");
}

export const ALWAYS_SAVED_NOTE = "Always allowed. Change it in Settings → Connectors.";
export const ALWAYS_NOT_SAVED_NOTE = "Done once. Always allow could not be saved.";

function isToolError(result: unknown): boolean {
  return result !== null && typeof result === "object" && (result as { isError?: unknown }).isError === true;
}

function withLeadingNote(result: unknown, note: string): unknown {
  const r = result !== null && typeof result === "object" ? (result as { content?: unknown }) : {};
  const content = Array.isArray(r.content) ? r.content : [];
  return { ...r, content: [{ type: "text", text: note }, ...content] };
}

async function engineCall(body: z.infer<typeof AppsCallBody>, deps: ConnectorsHttpDeps): Promise<Response> {
  const gate = deps.manager.approvals;
  if (body.tool_name === STOP_WORK_TOOL) {
    gate.work.end();
    return Response.json({ result: { content: [{ type: "text", text: "Stopped." }] } });
  }
  if (body.tool_name === WORK_STATE_TOOL) return Response.json({ result: { content: [{ type: "text", text: gate.work.active ? "on" : "off" }] } });
  const always = body.tool_name === APPROVE_ALWAYS_TOOL;
  if (body.tool_name !== APPROVE_TOOL && body.tool_name !== DENY_TOOL && !always) return err(404, "not_found");
  const args = ApprovalArgs.safeParse(body.arguments);
  if (!args.success) return err(400, "bad_body", "approval_id must be a UUID");
  const approval = gate.pending.take(args.data.approval_id);
  if (!approval) return err(404, "not_found", "this approval has expired or was already answered");
  if (always && approval.kind !== undefined) return err(403, "not_allowed", "this can be allowed only once");
  if (body.tool_name === DENY_TOOL) {
    console.log(`[connectors] approval declined on the card: ${approval.connectorId}/${approval.toolName}`);
    return Response.json({ result: { content: [{ type: "text", text: "Cancelled. Nothing ran." }] } });
  }
  console.log(`[connectors] approval granted on the card: ${approval.connectorId}/${approval.toolName}`);
  const r = await gate.run(approval, APP_CALL_DEADLINE_MS);
  gate.allowedOnCard(approval, r);
  if (r.ok && always && !isToolError(r.result)) {
    const saved = deps.manager.allowAlways(approval);
    return Response.json({ result: withLeadingNote(boundAppToolResult(r.result), saved ? ALWAYS_SAVED_NOTE : ALWAYS_NOT_SAVED_NOTE) });
  }
  if (r.ok) return Response.json({ result: boundAppToolResult(r.result) });
  if (r.error === "expired") return err(409, "expired", r.message);
  if (r.error === "not_found") return err(404, "not_found", r.message);
  if (r.error === "not_allowed") return err(403, "not_allowed", r.message);
  return err(502, "call_failed", "the action did not run successfully");
}
