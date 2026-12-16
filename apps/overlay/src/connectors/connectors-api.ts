/**
 * connectors-api (Phase 3a, spec D6) — token-gated client for the daemon's /connectors routes.
 *
 * Mirrors memory-api: fetchFn is injected (unit-testable without a network), the token rides the
 * Authorization: Bearer header ONLY (ADR-0013 — never logged, never in a URL/query/body), and every
 * outcome maps to a discriminated ApiResult so the UI can render an honest state.
 *
 * Every JSON response crosses a trust boundary and is zod-parsed before use; a body that does not
 * match the contract is `bad_response`, never cast through.
 */
import type { z } from "zod";
import {
  AppCallReply as AppCallResponse,
  CatalogReply as CatalogResponse,
  ConnectorErrorBody as ErrorBody,
  ConnectorListReply as ListResponse,
  ConnectorReply as ConnectorResponse,
  ImportPreviewReply as PreviewResponse,
  ImportReply as ImportResponse,
  OAuthStartReply as OAuthStartResponse,
  APP_CALL_TIMEOUT_MS,
  CATALOG_ADD_TIMEOUT_MS,
  CHECK_TIMEOUT_MS,
  OAUTH_START_TIMEOUT_MS,
  type AppCallRequest,
  type CatalogAddRequest,
  type CatalogEntryView,
  type ConnectorPatch,
  type ConnectorView,
  type ImportCandidate,
  type NewConnector,
} from "@agentic/contracts";

// The wire schemas, request bodies and route timeouts live in @agentic/contracts (ROUTE_IO).
export {
  APP_CALL_TIMEOUT_MS,
  CATALOG_ADD_TIMEOUT_MS,
  CatalogEntryView,
  CHECK_TIMEOUT_MS,
  ConnectorStatus,
  ConnectorToolView,
  ConnectorView,
  ImportCandidate,
  OAUTH_START_TIMEOUT_MS,
  Policy,
  TransportView,
} from "@agentic/contracts";
export type { AppCallRequest, CatalogAddRequest, ConnectorPatch, NewConnector } from "@agentic/contracts";

export type ApiResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "unauthorized" }                                       // 401 — token rejected
  | { kind: "not_found" }                                          // 404
  | { kind: "rejected"; status: number; error?: string; message?: string } // 400 / 403 / 409
  | { kind: "failed"; message?: string }                           // 502 — the server-side call failed
  | { kind: "bad_response" }                                       // 2xx body did not match the contract
  | { kind: "unreachable" };                                       // network error / timeout / other 5xx

export interface ConnectorsApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}

type Raw = { kind: "response"; status: number; body: unknown } | { kind: "unreachable" };

async function send(deps: ConnectorsApiDeps, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<Raw> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs ?? deps.timeoutMs ?? 8000);
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${deps.token}` }; // ADR-0013 — header only
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await deps.fetchFn(`${deps.baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal,
    });
    if (res.status === 204) return { kind: "response", status: 204, body: undefined };
    let parsed: unknown = undefined;
    try { parsed = await res.json(); } catch { parsed = undefined; }
    return { kind: "response", status: res.status, body: parsed };
  } catch {
    return { kind: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/** Map a raw response to an ApiResult; `okStatuses` + `schema` decide what counts as success. */
function interpret<T>(raw: Raw, okStatuses: readonly number[], schema: z.ZodType<T> | undefined): ApiResult<T> {
  if (raw.kind === "unreachable") return { kind: "unreachable" };
  const { status, body } = raw;
  if (okStatuses.includes(status)) {
    if (schema === undefined) return { kind: "ok", data: undefined as T };
    const parsed = schema.safeParse(body);
    return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "bad_response" };
  }
  if (status === 401) return { kind: "unauthorized" };
  if (status === 404) return { kind: "not_found" };
  const err = ErrorBody.safeParse(body);
  const detail: { error?: string; message?: string } = {};
  if (err.success) {
    detail.error = err.data.error;
    if (err.data.message !== undefined) detail.message = err.data.message;
  }
  if (status === 400 || status === 403 || status === 409) return { kind: "rejected", status, ...detail };
  if (status === 502) return { kind: "failed", ...(detail.message !== undefined ? { message: detail.message } : {}) };
  if (status >= 200 && status < 300) return { kind: "bad_response" }; // an unexpected success code
  return { kind: "unreachable" };
}

export type ApiFailure = Exclude<ApiResult<unknown>, { kind: "ok" }>;

/**
 * A short, honest message for a failed call (never the raw response). The daemon's own `message`
 * wins for rejected/failed; `wording` lets a surface phrase the generic cases its own way.
 */
export function describeFailure(r: ApiFailure, wording: Partial<Record<ApiFailure["kind"], string>> = {}): string {
  switch (r.kind) {
    case "unauthorized": return wording.unauthorized ?? "The engine rejected this app's token.";
    case "unreachable": return wording.unreachable ?? "Engine unreachable — is it running?";
    case "not_found": return wording.not_found ?? "Not found — it may have been removed.";
    case "rejected": return r.message ?? wording.rejected ?? `The engine refused the request${r.error !== undefined ? ` (${r.error})` : ""}.`;
    case "failed": return r.message ?? wording.failed ?? "The engine could not complete the request.";
    case "bad_response": return wording.bad_response ?? "The engine sent an unexpected response.";
  }
}

const enc = encodeURIComponent;

export async function listConnectors(deps: ConnectorsApiDeps): Promise<ApiResult<ConnectorView[]>> {
  const r = interpret(await send(deps, "GET", "/connectors"), [200], ListResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connectors } : r;
}

export async function addConnector(deps: ConnectorsApiDeps, body: NewConnector): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "POST", "/connectors", body), [201], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function updateConnector(deps: ConnectorsApiDeps, id: string, patch: ConnectorPatch): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "PATCH", `/connectors/${enc(id)}`, patch), [200], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

/** "Check again": the daemon reconnects now (no failure backoff) and returns the fresh view. */
export async function checkConnector(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "POST", `/connectors/${enc(id)}/check`, undefined, CHECK_TIMEOUT_MS), [200], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function deleteConnector(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<void>> {
  return interpret<void>(await send(deps, "DELETE", `/connectors/${enc(id)}`), [204], undefined);
}

export async function previewClaudeDesktopImport(deps: ConnectorsApiDeps): Promise<ApiResult<ImportCandidate[]>> {
  const r = interpret(await send(deps, "POST", "/connectors/import/claude-desktop", { confirm: false }), [200], PreviewResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.candidates } : r;
}

export async function confirmClaudeDesktopImport(
  deps: ConnectorsApiDeps, names: string[],
): Promise<ApiResult<{ imported: string[]; skipped: string[] }>> {
  return interpret(await send(deps, "POST", "/connectors/import/claude-desktop", { confirm: true, names }), [200], ImportResponse);
}

export async function listCatalog(deps: ConnectorsApiDeps): Promise<ApiResult<CatalogEntryView[]>> {
  const r = interpret(await send(deps, "GET", "/connectors/catalog"), [200], CatalogResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.catalog } : r;
}

/** POST /connectors/catalog/:id/add — the daemon builds a normal connector (secrets → Keychain). */
export async function addFromCatalog(deps: ConnectorsApiDeps, id: string, values: CatalogAddRequest = {}): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "POST", `/connectors/catalog/${enc(id)}/add`, values, CATALOG_ADD_TIMEOUT_MS), [201], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function startOAuth(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<string>> {
  const r = interpret(await send(deps, "POST", `/connectors/${enc(id)}/oauth/start`, undefined, OAUTH_START_TIMEOUT_MS), [200], OAuthStartResponse);
  if (r.kind !== "ok") return r;
  return isHttpUrl(r.data.authorization_url) ? { kind: "ok", data: r.data.authorization_url } : { kind: "bad_response" };
}

/** POST /connectors/apps/call. `result` is returned unparsed (unknown): the caller validates it
 *  as an MCP CallToolResult (see apps/bridge-routing.ts). Longer timeout: connect + a real tool call. */
export async function callAppTool(deps: ConnectorsApiDeps, req: AppCallRequest): Promise<ApiResult<unknown>> {
  const r = interpret(await send(deps, "POST", "/connectors/apps/call", req, APP_CALL_TIMEOUT_MS), [200], AppCallResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.result } : r;
}

/** POST /connectors/open-link — the daemon opens http/https URLs with the system browser. */
export async function openLink(deps: ConnectorsApiDeps, url: string): Promise<ApiResult<void>> {
  if (!isHttpUrl(url)) return { kind: "rejected", status: 400, error: "bad_url" };
  return interpret<void>(await send(deps, "POST", "/connectors/open-link", { url }), [204], undefined);
}

/** True only for an absolute http: or https: URL (https: only with `httpsOnly`). The daemon re-checks. */
export function isHttpUrl(value: string, opts: { httpsOnly?: boolean } = {}): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || (u.protocol === "http:" && opts.httpsOnly !== true);
  } catch {
    return false;
  }
}
