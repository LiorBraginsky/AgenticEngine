import type { z } from "zod";
import { createDaemonClient, type DaemonClient, type Sent } from "@agentic/daemon-client";
import {
  AppCallReply as AppCallResponse,
  CatalogReply as CatalogResponse,
  ConnectorErrorBody as ErrorBody,
  ConnectorListReply as ListResponse,
  ConnectorReply as ConnectorResponse,
  ImportPreviewReply as PreviewResponse,
  ImportReply as ImportResponse,
  OAuthStartReply as OAuthStartResponse,
  type AppCallRequest,
  type CatalogAddRequest,
  type CatalogEntryView,
  type ConnectorPatch,
  type ConnectorView,
  type ImportCandidate,
  type NewConnector,
} from "@agentic/contracts";

export {
  APP_CALL_TIMEOUT_MS,
  CATALOG_ADD_TIMEOUT_MS,
  CatalogEntryView,
  CHECK_TIMEOUT_MS,
  ConnectorView,
  ImportCandidate,
  OAUTH_START_TIMEOUT_MS,
  Policy,
  TransportView,
} from "@agentic/contracts";
export type { AppCallRequest, CatalogAddRequest, ConnectorPatch, NewConnector } from "@agentic/contracts";

export type ApiResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "unauthorized" }
  | { kind: "not_found" }
  | { kind: "rejected"; status: number; error?: string; message?: string }
  | { kind: "failed"; message?: string }
  | { kind: "bad_response" }
  | { kind: "unreachable" };

export interface ConnectorsApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}

type Raw = { kind: "response"; status: number; body: unknown } | { kind: "unreachable" };

type ConnectorsRoute =
  | "connectors.list" | "connectors.add" | "connectors.update" | "connectors.check" | "connectors.remove"
  | "connectors.import" | "connectors.catalog" | "connectors.catalog-add" | "connectors.oauth-start"
  | "connectors.apps-call" | "connectors.open-link";

const OWN_TIMEOUT: ReadonlySet<ConnectorsRoute> = new Set(["connectors.check", "connectors.catalog-add", "connectors.oauth-start", "connectors.apps-call"]);

const readBody = (res: Response): Promise<unknown> => (res.status === 204 ? Promise.resolve(undefined) : res.json());

interface Options {
  readonly timeoutMs: number | undefined;
  readonly headers?: { readonly "Content-Type": string };
  readonly read: (res: Response) => Promise<unknown>;
}

async function send(
  deps: ConnectorsApiDeps, id: ConnectorsRoute, run: (client: DaemonClient, opts: (body?: unknown) => Options) => Promise<Sent<unknown>>,
): Promise<Raw> {
  const client = createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
  const opts = (body?: unknown): Options => ({
    timeoutMs: OWN_TIMEOUT.has(id) ? undefined : deps.timeoutMs,
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" } } : {}),
    read: readBody,
  });
  const sent = await run(client, opts);
  if (sent.kind === "response") return { kind: "response", status: sent.status, body: sent.value };
  if (sent.kind === "unreadable") return { kind: "response", status: sent.status, body: undefined };
  return { kind: "unreachable" };
}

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
  if (status >= 200 && status < 300) return { kind: "bad_response" };
  return { kind: "unreachable" };
}

export type ApiFailure = Exclude<ApiResult<unknown>, { kind: "ok" }>;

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

export async function listConnectors(deps: ConnectorsApiDeps): Promise<ApiResult<ConnectorView[]>> {
  const r = interpret(await send(deps, "connectors.list", (c, o) => c.send("connectors.list", {}, o())), [200], ListResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connectors } : r;
}

export async function addConnector(deps: ConnectorsApiDeps, body: NewConnector): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "connectors.add", (c, o) => c.send("connectors.add", { body }, o(body))), [201], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function updateConnector(deps: ConnectorsApiDeps, id: string, patch: ConnectorPatch): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "connectors.update", (c, o) => c.send("connectors.update", { params: { id }, body: patch }, o(patch))), [200], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function checkConnector(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "connectors.check", (c, o) => c.send("connectors.check", { params: { id } }, o())), [200], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function deleteConnector(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<void>> {
  return interpret<void>(await send(deps, "connectors.remove", (c, o) => c.send("connectors.remove", { params: { id } }, o())), [204], undefined);
}

export const DESKTOP_APP = "Claude Desktop";
export const isFromDesktop = (source: ConnectorView["source"]): boolean => source === "claude-desktop";

export async function previewDesktopImport(deps: ConnectorsApiDeps): Promise<ApiResult<ImportCandidate[]>> {
  const body = { confirm: false } as const;
  const r = interpret(await send(deps, "connectors.import", (c, o) => c.send("connectors.import", { body }, o(body))), [200], PreviewResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.candidates } : r;
}

export async function confirmDesktopImport(
  deps: ConnectorsApiDeps, names: string[],
): Promise<ApiResult<{ imported: string[]; skipped: string[] }>> {
  const body = { confirm: true, names } as const;
  return interpret(await send(deps, "connectors.import", (c, o) => c.send("connectors.import", { body }, o(body))), [200], ImportResponse);
}

export async function listCatalog(deps: ConnectorsApiDeps): Promise<ApiResult<CatalogEntryView[]>> {
  const r = interpret(await send(deps, "connectors.catalog", (c, o) => c.send("connectors.catalog", {}, o())), [200], CatalogResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.catalog } : r;
}

export async function addFromCatalog(deps: ConnectorsApiDeps, id: string, values: CatalogAddRequest = {}): Promise<ApiResult<ConnectorView>> {
  const r = interpret(await send(deps, "connectors.catalog-add", (c, o) => c.send("connectors.catalog-add", { params: { entry: id }, body: values }, o(values))), [201], ConnectorResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.connector } : r;
}

export async function startOAuth(deps: ConnectorsApiDeps, id: string): Promise<ApiResult<string>> {
  const r = interpret(await send(deps, "connectors.oauth-start", (c, o) => c.send("connectors.oauth-start", { params: { id } }, o())), [200], OAuthStartResponse);
  if (r.kind !== "ok") return r;
  return isHttpUrl(r.data.authorization_url) ? { kind: "ok", data: r.data.authorization_url } : { kind: "bad_response" };
}

export async function callAppTool(deps: ConnectorsApiDeps, req: AppCallRequest): Promise<ApiResult<unknown>> {
  const r = interpret(await send(deps, "connectors.apps-call", (c, o) => c.send("connectors.apps-call", { body: req }, o(req))), [200], AppCallResponse);
  return r.kind === "ok" ? { kind: "ok", data: r.data.result } : r;
}

export async function openLink(deps: ConnectorsApiDeps, url: string): Promise<ApiResult<void>> {
  if (!isHttpUrl(url)) return { kind: "rejected", status: 400, error: "bad_url" };
  const body = { url };
  return interpret<void>(await send(deps, "connectors.open-link", (c, o) => c.send("connectors.open-link", { body }, o(body))), [204], undefined);
}

export function isHttpUrl(value: string, opts: { httpsOnly?: boolean } = {}): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || (u.protocol === "http:" && opts.httpsOnly !== true);
  } catch {
    return false;
  }
}
