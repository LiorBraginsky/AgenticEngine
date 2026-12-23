import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import { forgetResolved, resolveSecret, type ApiKeyName, type ResolveOpts } from "../../secrets/index.js";
import type { EndpointConfig, EndpointProfile } from "../config.js";
import type { ModelClient, ModelErrorKind, ModelRef } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, type AiSdkVendor } from "./ai-sdk-client.js";
import { stripTaggedBlocks } from "./strip-tagged-blocks.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { LOCAL_STALL, withStallWatch, type StallWatchOptions } from "./stall-watch.js";

export interface OpenAICompatClientOptions {
  stall?: StallWatchOptions;
  ref: ModelRef;
  endpoint: EndpointConfig;
  secret: ApiKeyName | null;
  tools: boolean;
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

interface Profile {
  forcedFinal: NonNullable<AiSdkVendor["forcedFinal"]>;
  reasoningEffort?: string;
  stripTaggedBlocks: boolean;
}

const PROFILES: Readonly<Record<EndpointProfile, Profile>> = {
  ollama: { forcedFinal: "drop_tools", reasoningEffort: "none", stripTaggedBlocks: true },
  generic: { forcedFinal: "tool_choice", stripTaggedBlocks: false },
};

// https://openrouter.ai/docs/api/reference/errors-and-debugging
// https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-common.cpp
const LIMITS: LimitRules = {
  tooLong: {
    codes: ["context_length_exceeded", "token_limit_exceeded", "exceed_context_size_error"],
    message: /maximum context length|context size has been exceeded/i,
  },
  noCredit: {
    codes: ["insufficient_quota", "payment_required", "openrouter_guardrail_budget", "openrouter_workspace_budget", "openrouter_key_limit"],
  },
  temporary: ["openrouter_in_flight_budget"],
};

const ChargedUsage = z.object({
  cost: z.number().nonnegative(),
  is_byok: z.boolean().optional(),
  cost_details: z.object({ upstream_inference_cost: z.number().nonnegative().nullish() }).nullish(),
});

// https://openrouter.ai/docs/cookbook/administration/usage-accounting
function chargedByOpenRouter(rawUsage: unknown): number | undefined {
  const parsed = ChargedUsage.safeParse(rawUsage);
  if (!parsed.success) return undefined;
  const { cost, is_byok: ownKey, cost_details: details } = parsed.data;
  if (!ownKey) return cost;
  const upstream = details?.upstream_inference_cost;
  return typeof upstream === "number" ? cost + upstream : undefined;
}

export function classifyOpenAICompatError(err: unknown, endpoint: EndpointConfig): { kind: ModelErrorKind; detail: string } {
  const limit = limitError(err, LIMITS);
  if (limit) return limit;
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind === "auth") return { kind, detail: `invalid/missing API key for endpoint "${endpoint.name}"` };
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status !== undefined) return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
  if (isConnectionFailure(err)) {
    return {
      kind: "unavailable",
      detail: endpoint.loopback ? `local model server not reachable at ${endpoint.baseUrl}` : "provider not reachable",
    };
  }
  return { kind: "unavailable", detail: "provider returned an invalid response" };
}

export function stallLimitsFor(endpoint: EndpointConfig, override?: StallWatchOptions): StallWatchOptions {
  return override ?? (endpoint.loopback ? LOCAL_STALL : {});
}

export function createOpenAICompatModelClient(opts: OpenAICompatClientOptions): ModelClient {
  const { endpoint } = opts;
  const profile = PROFILES[endpoint.profile];
  const providerName = `compat-${endpoint.name}`;
  const optionsKey = providerName.replace(/[_-]([a-z])/g, (_m, c: string) => c.toUpperCase());
  let cached: { key: string | undefined; provider: ReturnType<typeof createOpenAICompatible> } | null = null;

  function resolveKey(): { ok: true; key: string | undefined } | { ok: false; detail: string } {
    if (opts.apiKey) return { ok: true, key: opts.apiKey };
    if (opts.secret === null) return { ok: true, key: undefined };
    const r = resolveSecret(opts.secret, opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  const inner = createAiSdkClient({
    ref: opts.ref,
    capabilities: { tools: opts.tools, streaming: true, promptCaching: false },
    forcedFinal: profile.forcedFinal,
    ...(profile.reasoningEffort ? { providerOptions: { [optionsKey]: { reasoningEffort: profile.reasoningEffort } } } : {}),
    classifyError: (err) => classifyOpenAICompatError(err, endpoint),
    ...(new URL(endpoint.baseUrl).hostname === "openrouter.ai" ? { chargedUsd: chargedByOpenRouter } : {}),
    onKeyRefused: () => {
      if (opts.secret !== null) forgetResolved(opts.secret, opts.resolverOpts);
    },
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[openai-compat-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = {
          key: key.key,
          provider: createOpenAICompatible({
            name: providerName,
            baseURL: endpoint.baseUrl,
            includeUsage: true,
            ...(key.key ? { apiKey: key.key } : {}),
            fetch: withHttpStatusLog(providerName, withStallWatch(opts.fetch, stallLimitsFor(endpoint, opts.stall))),
          }),
        };
      }
      return { ok: true, model: cached.provider.chatModel(opts.ref.model) };
    },
  });
  if (!profile.stripTaggedBlocks) return inner;
  return { ref: inner.ref, capabilities: inner.capabilities, stream: (req, signal) => stripTaggedBlocks(inner.stream(req, signal)) };
}
