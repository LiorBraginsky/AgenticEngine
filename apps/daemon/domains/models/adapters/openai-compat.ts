import { createOpenAICompatible, type MetadataExtractor } from "@ai-sdk/openai-compatible";
import { z } from "zod";
import { forgetResolved, resolveSecret, type ApiKeyName, type ResolveOpts } from "../../secrets/index.js";
import type { EndpointConfig, EndpointProfile } from "../config.js";
import type { ModelClient, ModelErrorKind, ModelRef } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, type AiSdkVendor, type ProviderOptions } from "./ai-sdk-client.js";
import { stripTaggedBlocks } from "./strip-tagged-blocks.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { effortsFromList } from "./listed-efforts.js";
import { readItems } from "./read-list.js";
import { LOCAL_STALL, withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { deeperEfforts, EFFORTS, type DeeperEfforts } from "./thinking.js";
import type { VendorSearch } from "./web-search.js";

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

const CitationChunk = z.object({ choices: z.array(z.object({ delta: z.object({ annotations: z.array(z.unknown()) }) })) });
const UrlCitation = z.object({ type: z.literal("url_citation"), url_citation: z.object({ url: z.string(), title: z.string().nullish() }) });
const SearchUsage = z.object({ server_tool_use_details: z.object({ web_search_requests: z.number().int().nonnegative() }) });
const FoundSources = z.object({ webSearch: z.object({ sources: z.array(z.object({ url: z.string(), title: z.string().optional() })) }) });

const ReasoningChunk = z.object({ choices: z.array(z.object({ delta: z.object({ reasoning_details: z.array(z.object({ type: z.string() }).passthrough()) }) })) });
type ReasoningDetail = Record<string, unknown> & { type: string };
const FoundReasoning = z.object({ openRouterReasoning: z.object({ details: z.array(z.record(z.string(), z.unknown())) }) });

function addDetail(details: ReasoningDetail[], next: ReasoningDetail): void {
  const last = details.at(-1);
  const grows = next.type === "reasoning.text" ? "text" : next.type === "reasoning.summary" ? "summary" : undefined;
  if (last === undefined || grows === undefined || last.type !== next.type || last["index"] !== next["index"]) {
    details.push({ ...next });
    return;
  }
  const given = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null && value !== undefined));
  Object.assign(last, given, { [grows]: `${String(last[grows] ?? "")}${String(next[grows] ?? "")}` });
}

// https://openrouter.ai/docs/guides/best-practices/reasoning-tokens#preserving-reasoning
function openRouterThought(metadata: unknown): ProviderOptions | undefined {
  const found = FoundReasoning.safeParse(metadata);
  return found.success ? { openaiCompatible: { reasoning_details: found.data.openRouterReasoning.details } } : undefined;
}

const openRouterExtras: MetadataExtractor = {
  extractMetadata: async () => undefined,
  createStreamExtractor() {
    const sources: Array<{ url: string; title?: string }> = [];
    const details: ReasoningDetail[] = [];
    return {
      processChunk(chunk) {
        const thought = ReasoningChunk.safeParse(chunk);
        for (const detail of thought.success ? thought.data.choices.flatMap((c) => c.delta.reasoning_details) : []) addDetail(details, detail);
        const parsed = CitationChunk.safeParse(chunk);
        for (const annotation of parsed.success ? parsed.data.choices.flatMap((c) => c.delta.annotations) : []) {
          const citation = UrlCitation.safeParse(annotation);
          if (!citation.success) continue;
          const { url, title } = citation.data.url_citation;
          sources.push({ url, ...(title ? { title } : {}) });
        }
      },
      buildMetadata: () =>
        sources.length + details.length === 0
          ? undefined
          : { ...(sources.length > 0 ? { webSearch: { sources } } : {}), ...(details.length > 0 ? { openRouterReasoning: { details: details as never } } : {}) },
    };
  },
};

// https://openrouter.ai/terms (5.1: the terms of the model's own provider apply)
const SEARCH_TERMS_ALLOW = /^(anthropic|openai)\//;

const OPENROUTER_HOST = /(^|\.)openrouter\.ai\.?$/;
const ALWAYS_SEARCHES = /:online(:|$)/i;
const ONLINE_REFUSED =
  "tasks can't use a model with \":online\": it searches the web in every request and may use another company's search. Choose the model without \":online\".";

// https://openrouter.ai/docs/guides/features/plugins/web-search
function openRouterSearch(optionsKey: string): VendorSearch {
  return {
    providerOptions: { [optionsKey]: { plugins: [{ id: "web", engine: "native" }] } },
    report({ usage, metadata }) {
      const counted = SearchUsage.safeParse(usage);
      const found = FoundSources.safeParse(metadata);
      return {
        searches: counted.success ? counted.data.server_tool_use_details.web_search_requests : null,
        usd: null,
        ...(found.success ? { sources: found.data.webSearch.sources } : {}),
      };
    },
  };
}

const Effort = z.enum(EFFORTS);
const Thinks = z.object({
  id: z.string(),
  top_provider: z.object({ max_completion_tokens: z.number().positive().optional().catch(undefined) }).nullish().catch(undefined),
  reasoning: z
    .object({
      supported_efforts: z.array(z.string()).catch([]),
      default_effort: Effort.optional().catch(undefined),
      default_enabled: z.boolean().optional().catch(undefined),
    })
    .nullish()
    .catch(undefined),
});

// https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
const openRouterEfforts = effortsFromList((body, model): DeeperEfforts | "always_same" | undefined => {
  const listed = readItems((body as { data?: unknown } | null)?.data, Thinks);
  const entry = listed?.find((m) => m.id === model) ?? listed?.find((m) => m.id === model.replace(/:[^:/]*$/, ""));
  if (entry === undefined) return undefined;
  const { supported_efforts: offered = [], default_effort: usual = "medium", default_enabled: thinks } = entry.reasoning ?? {};
  const efforts = deeperEfforts(offered, thinks === false ? "none" : usual);
  const most = entry.top_provider?.max_completion_tokens;
  return efforts === "always_same" || most === undefined ? efforts : { ...efforts, maxOutputTokens: most };
});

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
  const openRouter = OPENROUTER_HOST.test(new URL(endpoint.baseUrl).hostname);
  let cached: { key: string | undefined; patience: number; provider: ReturnType<typeof createOpenAICompatible> } | null = null;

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
    ...(openRouter
      ? { deeper: (stop) => openRouterEfforts({ model: opts.ref.model, url: `${endpoint.baseUrl}/models`, fetch: opts.fetch ?? globalThis.fetch, stop }) }
      : {}),
    ...(openRouter ? { chargedUsd: chargedByOpenRouter, messageThought: openRouterThought } : {}),
    ...(openRouter && SEARCH_TERMS_ALLOW.test(opts.ref.model) ? { search: openRouterSearch(optionsKey) } : {}),
    ...(openRouter && ALWAYS_SEARCHES.test(opts.ref.model) ? { taskRefusal: ONLINE_REFUSED } : {}),
    onKeyRefused: () => {
      if (opts.secret !== null) forgetResolved(opts.secret, opts.resolverOpts);
    },
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model(patience) {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[openai-compat-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key || cached.patience !== patience) {
        cached = {
          key: key.key,
          patience,
          provider: createOpenAICompatible({
            name: providerName,
            baseURL: endpoint.baseUrl,
            includeUsage: true,
            ...(openRouter ? { metadataExtractor: openRouterExtras } : {}),
            ...(key.key ? { apiKey: key.key } : {}),
            fetch: withHttpStatusLog(providerName, withStallWatch(opts.fetch, stallLimitsFor(endpoint, opts.stall), patience)),
          }),
        };
      }
      return { ok: true, model: cached.provider.chatModel(opts.ref.model) };
    },
  });
  if (!profile.stripTaggedBlocks) return inner;
  return { ...inner, stream: (req, signal) => stripTaggedBlocks(inner.stream(req, signal)) };
}
