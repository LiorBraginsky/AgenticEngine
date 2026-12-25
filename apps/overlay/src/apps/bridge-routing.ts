import { z } from "zod";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  callAppTool, openLink, isHttpUrl, describeFailure,
  type ApiResult, type AppCallRequest, type ConnectorsApiDeps,
} from "../connectors/connectors-api.js";

export type AppCallToolResult = Awaited<ReturnType<NonNullable<AppBridge["oncalltool"]>>>;
export type AppOpenLinkResult = Awaited<ReturnType<NonNullable<AppBridge["onopenlink"]>>>;

export interface AppRouterApi {
  callAppTool: (req: AppCallRequest) => Promise<ApiResult<unknown>>;
  openLink: (url: string) => Promise<ApiResult<void>>;
}

export interface AppRouterDeps {
  connectorId: string;
  api: AppRouterApi;
  onDone?: (tool: string) => void;
}

export function apiFromDeps(deps: () => Promise<ConnectorsApiDeps>): AppRouterApi {
  return {
    callAppTool: async (req) => callAppTool(await deps(), req),
    openLink: async (url) => openLink(await deps(), url),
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

const APP_CALL_WORDING = {
  not_found: "The connector or tool was not found.",
  failed: "The tool call failed.",
  unreachable: "The engine is unreachable.",
} as const;

export async function routeAppToolCall(deps: AppRouterDeps, params: unknown): Promise<AppCallToolResult> {
  const p = CallParams.safeParse(params);
  if (!p.success) return errorResult("Invalid tool call.");
  const r = await deps.api.callAppTool({
    connector_id: deps.connectorId,
    tool_name: p.data.name,
    arguments: p.data.arguments ?? {},
  });
  if (deps.onDone && (r.kind === "ok" || r.kind === "failed")) setTimeout(deps.onDone, 0, p.data.name);
  if (r.kind !== "ok") return errorResult(describeFailure(r, APP_CALL_WORDING));
  const parsed = parseCallToolResult(r.data);
  return parsed ?? errorResult("The tool returned an invalid result.");
}

export function parseCallToolResult(value: unknown): AppCallToolResult | undefined {
  const parsed = CallToolResultSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export async function routeOpenLink(deps: AppRouterDeps, params: unknown): Promise<AppOpenLinkResult> {
  const p = OpenLinkParams.safeParse(params);
  if (!p.success || !isHttpUrl(p.data.url)) return { isError: true };
  const r = await deps.api.openLink(p.data.url);
  return r.kind === "ok" ? {} : { isError: true };
}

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
