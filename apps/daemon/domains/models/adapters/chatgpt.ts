// https://developers.openai.com/siwc/token-sharing-open-source
import { createOpenAI } from "@ai-sdk/openai";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, unwrapRetry } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError } from "./limit-errors.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { OPENAI_BASE_URL, OPENAI_LIMITS, OPENAI_SEARCH, openAIEfforts } from "./openai.js";

export type ChatGPTAccessToken = (signal?: AbortSignal) => Promise<{ ok: true; token: string } | { ok: false; detail: string }>;

export interface ChatGPTClientOptions {
  model: string;
  accessToken: ChatGPTAccessToken;
  signInId?: () => string | undefined;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
}

export const TOOL_NAMESPACE = "engine";
const NAMESPACE_DESCRIPTION = "The assistant's own tools (memory and on-screen actions).";

const UNSUPPORTED_FIELDS = [
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "prompt",
  "prompt_cache_retention",
  "previous_response_id",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
] as const;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export function toPlanRouteBody(body: Json): Json {
  const out: Json = { ...body };
  for (const f of UNSUPPORTED_FIELDS) delete out[f];
  out["store"] = false;
  out["stream"] = true;

  const tools = Array.isArray(body["tools"]) ? (body["tools"] as unknown[]) : [];
  const functions = tools.filter((t) => isObj(t) && t["type"] === "function");
  const names = new Set(functions.map((t) => (t as Json)["name"]));
  if (functions.length > 0) {
    const others = tools.filter((t) => !(isObj(t) && t["type"] === "function"));
    out["tools"] = [...others, { type: "namespace", name: TOOL_NAMESPACE, description: NAMESPACE_DESCRIPTION, tools: functions }];
  }

  if (Array.isArray(body["input"])) {
    out["input"] = (body["input"] as unknown[]).map((item) => {
      if (!isObj(item)) return item;
      if (item["role"] === "system") return { ...item, role: "developer" };
      if (item["type"] === "function_call" && names.has(item["name"]) && item["namespace"] === undefined) {
        return { ...item, namespace: TOOL_NAMESPACE };
      }
      return item;
    });
  }
  return out;
}

export class ChatGPTSignInError extends Error {
  override readonly name = "ChatGPTSignInError";
}

export class ChatGPTRequestShapeError extends Error {
  override readonly name = "ChatGPTRequestShapeError";
}

export function planRouteFetch(accessToken: ChatGPTAccessToken, inner: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const f = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Promise<Response> => {
    const t = await accessToken(init?.signal ?? undefined);
    if (!t.ok) throw new ChatGPTSignInError(t.detail);
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${t.token}`);
    const raw = init?.body;
    const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : undefined;
    if (!isObj(parsed)) throw new ChatGPTRequestShapeError("request body could not be rewritten for the ChatGPT plan route");
    return inner(input, { ...init, headers, body: JSON.stringify(toPlanRouteBody(parsed)) });
  };
  return f as typeof globalThis.fetch;
}

const SIGN_IN_AGAIN = "ChatGPT sign-in no longer valid; run chatgpt-sign-in again";
const PLAN_LIMIT = "ChatGPT plan usage limit reached (see chatgpt.com/settings/usage)";
const NOT_ALLOWED = "ChatGPT plan usage is not available for this account, workspace or region";

const CODE_KIND: Readonly<Record<string, { kind: ModelErrorKind; detail: string }>> = {
  subscription_sharing_usage_limit_exceeded: { kind: "rate_limit", detail: PLAN_LIMIT },
  subscription_sharing_user_not_eligible: { kind: "auth", detail: NOT_ALLOWED },
  subscription_sharing_route_not_supported: { kind: "bad_request", detail: "ChatGPT plan route refused this endpoint" },
  subscription_sharing_unsupported_capability: { kind: "bad_request", detail: "ChatGPT plan route refused a feature of this request" },
  subscription_sharing_invalid_user: { kind: "auth", detail: SIGN_IN_AGAIN },
  chatpass_v2_scope_not_authorized: { kind: "auth", detail: NOT_ALLOWED },
  chatpass_v2_invalid_authorization_context: { kind: "auth", detail: NOT_ALLOWED },
  subscription_sharing_usage_unavailable: { kind: "unavailable", detail: "ChatGPT plan usage could not be checked; try again later" },
  subscription_sharing_user_unavailable: { kind: "unavailable", detail: "ChatGPT account temporarily unavailable; try again later" },
};

function errorCode(err: unknown): string | undefined {
  const e = unwrapRetry(err);
  if (!isObj(e) && !(e instanceof Error)) return undefined;
  const r = e as unknown as Json;
  const data = isObj(r["data"]) ? r["data"] : undefined;
  const candidates = [
    r["code"],
    data?.["code"],
    isObj(data?.["error"]) ? data["error"]["code"] : undefined,
    isObj(data?.["response"]) && isObj(data["response"]["error"]) ? data["response"]["error"]["code"] : undefined,
  ];
  if (typeof r["responseBody"] === "string") {
    try {
      const b: unknown = JSON.parse(r["responseBody"]);
      if (isObj(b)) candidates.push(isObj(b["error"]) ? b["error"]["code"] : b["code"]);
    } catch {
    }
  }
  return candidates.find((c): c is string => typeof c === "string");
}

export function classifyChatGPTError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const e = unwrapRetry(err);
  if (e instanceof ChatGPTSignInError) return { kind: "auth", detail: e.message };
  if (e instanceof ChatGPTRequestShapeError) return { kind: "bad_request", detail: e.message };
  const code = errorCode(err);
  if (code !== undefined && CODE_KIND[code]) return CODE_KIND[code];
  const limit = limitError(err, OPENAI_LIMITS);
  if (limit) return limit;
  const status = errorStatus(err);
  if (status === 401) return { kind: "auth", detail: SIGN_IN_AGAIN };
  if (status === 403) return { kind: "auth", detail: NOT_ALLOWED };
  if (status === 429) return { kind: "rate_limit", detail: PLAN_LIMIT };
  if (status === 400 || status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

export function createChatGPTModelClient(opts: ChatGPTClientOptions): ModelClient {
  const provider = (patience: number): ReturnType<typeof createOpenAI> =>
    createOpenAI({
      apiKey: "chatgpt-oauth",
      baseURL: OPENAI_BASE_URL,
      fetch: withHttpStatusLog("chatgpt", withStallWatch(planRouteFetch(opts.accessToken, opts.fetch), opts.stall, patience)),
    });
  return createAiSdkClient({
    ref: { provider: "chatgpt", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    taskPlan: { name: "ChatGPT", signInId: opts.signInId ?? (() => undefined) },
    reasoning: "low",
    deeper: async () => openAIEfforts(opts.model),
    providerOptions: { openai: { store: false } },
    classifyError: classifyChatGPTError,
    search: OPENAI_SEARCH,
    maxRetries: opts.maxRetries ?? 0,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model: (patience) => ({ ok: true, model: provider(patience).responses(opts.model) }),
  });
}
