/**
 * MCP App bridge routing (Phase 3a spec D4) — the host-side decisions for requests an app sends
 * over the AppBridge, factored out of the iframe wiring so they are unit-testable.
 *
 *   tools/call             → POST /connectors/apps/call, ALWAYS with the shown app's connector_id
 *                            (the app cannot name another connector; the daemon re-checks policy)
 *   ui/open-link           → POST /connectors/open-link (http/https only; the daemon opens it)
 *   ui/message             → refused (no injection into the conversation in 3a)
 *   ui/update-model-context→ refused (same)
 *
 * Everything the app sends is untrusted: params are schema-checked here even though AppBridge has
 * already validated the JSON-RPC envelope, and the daemon's result is parsed as an MCP
 * CallToolResult before it is handed back to the app.
 */
import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  callAppTool, openLink, isHttpUrl,
  type ApiResult, type AppCallRequest, type ConnectorsApiDeps,
} from "../connectors/connectors-api.js";

/** The result type AppBridge expects from its tools/call handler. */
export type AppCallToolResult = Awaited<ReturnType<NonNullable<AppBridge["oncalltool"]>>>;
export type AppOpenLinkResult = Awaited<ReturnType<NonNullable<AppBridge["onopenlink"]>>>;

/** Seam over the two daemon routes the bridge may use (defaults: the real connectors-api). */
export interface AppRouterApi {
  callAppTool: (req: AppCallRequest) => Promise<ApiResult<unknown>>;
  openLink: (url: string) => Promise<ApiResult<void>>;
}

export interface AppRouterDeps {
  /** The connector that produced the shown app. Fixed per mounted app — never taken from the app. */
  connectorId: string;
  api: AppRouterApi;
}

export function apiFromDeps(deps: ConnectorsApiDeps): AppRouterApi {
  return {
    callAppTool: (req) => callAppTool(deps, req),
    openLink: (url) => openLink(deps, url),
  };
}

const CallParams = z.object({
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const OpenLinkParams = z.object({ url: z.string().max(4096) });

function errorResult(text: string): AppCallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function describeFailure(r: Exclude<ApiResult<unknown>, { kind: "ok" }>): string {
  switch (r.kind) {
    case "rejected": return r.message ?? (r.status === 403 ? "This tool is not allowed." : "The request was rejected.");
    case "not_found": return "The connector or tool was not found.";
    case "failed": return r.message ?? "The tool call failed.";
    case "unauthorized": return "The engine rejected this request.";
    case "bad_response": return "The engine returned an unexpected response.";
    case "unreachable": return "The engine is unreachable.";
  }
}

/** tools/call from the app. Never throws: every failure is an `isError` CallToolResult. */
export async function routeAppToolCall(deps: AppRouterDeps, params: unknown): Promise<AppCallToolResult> {
  const p = CallParams.safeParse(params);
  if (!p.success) return errorResult("Invalid tool call.");
  const r = await deps.api.callAppTool({
    connector_id: deps.connectorId,
    tool_name: p.data.name,
    arguments: p.data.arguments ?? {},
  });
  if (r.kind !== "ok") return errorResult(describeFailure(r));
  const parsed = parseCallToolResult(r.data);
  return parsed ?? errorResult("The tool returned an invalid result.");
}

/** Validate an unknown value as an MCP CallToolResult (undefined when it is not one). */
export function parseCallToolResult(value: unknown): AppCallToolResult | undefined {
  const parsed = CallToolResultSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** ui/open-link from the app. Only http/https; the daemon opens it (argument array, no shell). */
export async function routeOpenLink(deps: AppRouterDeps, params: unknown): Promise<AppOpenLinkResult> {
  const p = OpenLinkParams.safeParse(params);
  if (!p.success || !isHttpUrl(p.data.url)) return { isError: true };
  const r = await deps.api.openLink(p.data.url);
  return r.kind === "ok" ? {} : { isError: true };
}

/** Requests the 3a host deliberately does not support; the handler throws → JSON-RPC error. */
export type RefusedAppMethod = "ui/message" | "ui/update-model-context";

export class AppRequestRefusedError extends Error {
  constructor(method: RefusedAppMethod) {
    super(`${method} is not supported by this host yet`);
    this.name = "AppRequestRefusedError";
  }
}

export function refuseAppRequest(method: RefusedAppMethod): never {
  throw new AppRequestRefusedError(method);
}
