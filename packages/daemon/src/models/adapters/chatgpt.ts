/**
 * chatgpt.ts — "Sign in with ChatGPT" plan usage (Phase 2 S2c): the user's ChatGPT plan pays
 * for inference, through OpenAI's documented route for open-source and local apps.
 *
 * Same Responses API as openai.ts (`@ai-sdk/openai`, pinned `https://api.openai.com/v1`), with
 * two differences, both at the fetch layer so the SDK still streams and parses:
 *  - Auth is an OAuth access token from a `ChatGPTAccessToken` source, read per request (it
 *    expires hourly), never the API key.
 *  - The body is rewritten to what the preview route accepts (`toPlanRouteBody`): store off,
 *    stream on, no `max_output_tokens`/`temperature`/…, no `system` items, function tools
 *    grouped in one namespace. Contract: orchestration/docs/specs/phase-2-s2-providers-keys-
 *    and-sign-in.md §S2c and developers.openai.com/siwc/token-sharing-open-source.
 *
 * Plan errors stop the turn; there is never a silent switch to a paid route. The SDK does not
 * retry by default here, so a plan limit is not hammered.
 */
import { createOpenAI } from "@ai-sdk/openai";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, unwrapRetry } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { OPENAI_BASE_URL } from "./openai.js";

/** Where the access token comes from. Never returns or logs anything but the token itself. */
export type ChatGPTAccessToken = (signal?: AbortSignal) => Promise<{ ok: true; token: string } | { ok: false; detail: string }>;

export interface ChatGPTClientOptions {
  model: string;
  accessToken: ChatGPTAccessToken;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Default 0: a plan limit or a refused grant does not get better by asking again. */
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
}

/** All function tools go into this one namespace on the wire. */
export const TOOL_NAMESPACE = "engine";
const NAMESPACE_DESCRIPTION = "The assistant's own tools (memory and on-screen actions).";

/** Request fields the plan route rejects (preview limitations, checked 2026-12-09). */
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

/** Rewrite a Responses request body for the plan route. Pure; the input is not changed. */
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

/** The sign-in source said no (missing, expired, refresh refused): no request was sent. */
export class ChatGPTSignInError extends Error {
  override readonly name = "ChatGPTSignInError";
}

/** Fetch for the plan route: fresh bearer token per request, rewritten body. */
export function planRouteFetch(accessToken: ChatGPTAccessToken, inner: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const f = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Promise<Response> => {
    const t = await accessToken(init?.signal ?? undefined);
    if (!t.ok) throw new ChatGPTSignInError(t.detail);
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${t.token}`);
    let body = init?.body;
    if (typeof body === "string" && headers.get("content-type")?.includes("application/json")) {
      const parsed: unknown = JSON.parse(body);
      if (isObj(parsed)) body = JSON.stringify(toPlanRouteBody(parsed));
    }
    return inner(input, { ...init, headers, ...(body !== undefined ? { body } : {}) });
  };
  return f as typeof globalThis.fetch;
}

const SIGN_IN_AGAIN = "ChatGPT sign-in no longer valid; run chatgpt-sign-in again";
const PLAN_LIMIT = "ChatGPT plan usage limit reached (see chatgpt.com/settings/usage)";
const NOT_ALLOWED = "ChatGPT plan usage is not available for this account, workspace or region";

/** Plan-route error codes with their own recovery (errors-and-recovery, 2026-12-09). */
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

/** The machine-readable code of a plan-route error, wherever the SDK put it. */
function errorCode(err: unknown): string | undefined {
  const e = unwrapRetry(err);
  if (!isObj(e) && !(e instanceof Error)) return undefined;
  const r = e as unknown as Json;
  const data = isObj(r["data"]) ? r["data"] : undefined;
  const candidates = [
    r["code"],
    isObj(data?.["error"]) ? data["error"]["code"] : undefined,
    isObj(data?.["response"]) && isObj(data["response"]["error"]) ? data["response"]["error"]["code"] : undefined,
  ];
  if (typeof r["responseBody"] === "string") {
    try {
      const b: unknown = JSON.parse(r["responseBody"]);
      if (isObj(b) && isObj(b["error"])) candidates.push(b["error"]["code"]);
    } catch {
      // Not JSON (e.g. `{detail}` admission text or HTML): the status decides.
    }
  }
  return candidates.find((c): c is string => typeof c === "string");
}

export function classifyChatGPTError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const e = unwrapRetry(err);
  if (e instanceof ChatGPTSignInError) return { kind: "auth", detail: e.message };
  const code = errorCode(err);
  if (code !== undefined && CODE_KIND[code]) return CODE_KIND[code];
  const status = errorStatus(err);
  if (status === 401) return { kind: "auth", detail: SIGN_IN_AGAIN };
  if (status === 403) return { kind: "auth", detail: NOT_ALLOWED };
  if (status === 429) return { kind: "rate_limit", detail: PLAN_LIMIT };
  if (status === 400 || status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

export function createChatGPTModelClient(opts: ChatGPTClientOptions): ModelClient {
  // The SDK wants an API key; the real bearer is set per request by planRouteFetch.
  const provider = createOpenAI({
    apiKey: "chatgpt-oauth",
    baseURL: OPENAI_BASE_URL,
    fetch: withHttpStatusLog("chatgpt", withStallWatch(planRouteFetch(opts.accessToken, opts.fetch), opts.stall)),
  });
  return createAiSdkClient({
    ref: { provider: "chatgpt", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    providerOptions: { openai: { store: false } },
    classifyError: classifyChatGPTError,
    maxRetries: opts.maxRetries ?? 0,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model: () => ({ ok: true, model: provider.responses(opts.model) }),
  });
}
