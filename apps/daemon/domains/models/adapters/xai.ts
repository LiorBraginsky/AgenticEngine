import { createXai, xai, xaiModelCapabilities } from "@ai-sdk/xai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { z } from "zod";
import { forgetResolved, modelSecretName, resolveSecret, type ResolveOpts } from "../../secrets/index.js";
import type { ModelClient, ModelErrorKind, VendorModelList } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, unwrapRetry } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { effortsFromList } from "./listed-efforts.js";
import { listRefusal } from "./list-refusal.js";
import { readItems } from "./read-list.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { deeperEfforts } from "./thinking.js";
import type { VendorSearch } from "./web-search.js";

export interface XaiClientOptions {
  model: string;
  apiKey?: string | undefined;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
}

export const XAI_BASE_URL = "https://api.grok.com/v1";
export const XAI_SECRET = modelSecretName("xai");

const REQUEST_OPTIONS = { store: false, promptCacheKey: crypto.randomUUID() };

const LIMITS: LimitRules = {
  tooLong: { codes: ["context_length_exceeded"] },
  noCredit: { codes: ["insufficient_quota"] },
};

// The docs name only the statuses, not these texts: https://docs.grok.com/developers/debugging
const SAID: ReadonlyArray<readonly [RegExp, ModelErrorKind]> = [
  // https://github.com/anomalyco/opencode/issues/52112
  [/incorrect api key/i, "auth"],
  // https://github.com/continuedev/continue/issues/10740 and https://github.com/continuedev/continue/issues/12670
  [/used all available credits|monthly spending limit|doesn't have any credits/i, "no_credit"],
  // https://github.com/cline/cline/issues/3120
  [/maximum prompt length/i, "too_long"],
  // https://github.com/ukgovernmentbeis/inspect_ai/issues/2267
  [/violates usage guidelines/i, "bad_request"],
];

const Said = z.object({ message: z.string(), statusCode: z.number().optional().catch(undefined) });

export function classifyXaiError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const said = Said.safeParse(unwrapRetry(err));
  const known = said.success ? SAID.find(([text]) => text.test(said.data.message))?.[1] : undefined;
  if (known) return { kind: known, detail: STATUS_DETAIL[known] };
  const limit = limitError(err, LIMITS);
  if (limit) return limit;
  const status = errorStatus(err) ?? said.data?.statusCode;
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

const TICKS_PER_USD = 1e10;
const Charged = z.object({ cost_in_usd_ticks: z.number().nonnegative() });

// https://docs.grok.com/developers/cost-tracking
function chargedByXai(rawUsage: unknown): number | null {
  const usage = Charged.safeParse(rawUsage);
  return usage.success ? usage.data.cost_in_usd_ticks / TICKS_PER_USD : null;
}

const SearchUsage = z.object({ server_side_tool_usage_details: z.object({ web_search_calls: z.number().int().nonnegative() }) });

// https://docs.grok.com/developers/tools/web-search and https://docs.grok.com/developers/tools/citations
const SEARCH: VendorSearch = {
  tools: { web_search: xai.tools.webSearch() },
  providerOptions: { xai: { ...REQUEST_OPTIONS, include: ["no_inline_citations"], maxTurns: 5 } },
  report({ usage }) {
    const counted = SearchUsage.safeParse(usage);
    return { searches: counted.success ? counted.data.server_side_tool_usage_details.web_search_calls : null, usd: null };
  },
};

const price = z.number().positive();
const Priced = z.object({
  id: z.string(),
  created: z.number().positive().optional().catch(undefined),
  context_length: z.number().positive().optional().catch(undefined),
  prompt_text_token_price: price,
  completion_text_token_price: price,
  image_price: z.unknown(),
});

const PRICE_UNITS_PER_USD = 10_000;
// https://docs.grok.com/developers/model-capabilities/text/multi-agent
const TAKES_NO_TOOLS = /multi-agent/;

// https://docs.grok.com/developers/rest-api-reference/inference/models
export const XAI_MODELS: VendorModelList = {
  url: `${XAI_BASE_URL}/models`,
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  refusal: listRefusal("xai", classifyXaiError),
  // xAI names no format: https://benchmarks.redactsecret.dev/report/families/xai--api-key/
  otherKeys: { "xai-token-": "Management Key" },
  read: (body) =>
    readItems((body as { data?: unknown } | null)?.data, Priced)
      ?.filter((m) => !m.image_price && !TAKES_NO_TOOLS.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.id,
        inPrice: m.prompt_text_token_price / PRICE_UNITS_PER_USD,
        outPrice: m.completion_text_token_price / PRICE_UNITS_PER_USD,
        ...(m.context_length !== undefined ? { contextTokens: m.context_length } : {}),
        ...(m.created !== undefined ? { created: m.created } : {}),
      })),
  // https://docs.grok.com/developers/faq/security
  retention(headers) {
    const zeroRetention = headers.get("x-zero-data-retention");
    if (zeroRetention === "true") return "not_kept";
    return zeroRetention === "false" ? "kept" : undefined;
  },
};

// https://docs.grok.com/developers/model-capabilities/text/reasoning
const THINKS_LITTLE: ReadonlySet<string> = new Set(["grok-4.7", "grok-4.6", "grok-4.5", "grok-4.3"]);
const VENDOR_DEFAULT = "high";
const Efforts = z.object({
  id: z.string(),
  aliases: z.array(z.string()).catch([]),
  capabilities: z.object({ reasoning_effort: z.array(z.string()) }),
});

const listedEfforts = effortsFromList((body, model): readonly string[] | undefined =>
  readItems((body as { data?: unknown } | null)?.data, Efforts)?.find((m) => m.id === model || m.aliases.includes(model))?.capabilities.reasoning_effort,
);

async function offeredEfforts(model: string, key: string, fetch: typeof globalThis.fetch, stop: AbortSignal | undefined): Promise<readonly string[] | undefined> {
  const known = THINKS_LITTLE.has(model) ? xaiModelCapabilities(model)?.endpoints.responses?.capabilities.reasoning.efforts : undefined;
  return known ?? listedEfforts({ model, url: XAI_MODELS.url, headers: XAI_MODELS.headers(key), fetch, stop });
}

export function createXaiModelClient(opts: XaiClientOptions): ModelClient {
  let cached: { key: string; patience: number; provider: ReturnType<typeof createXai> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    if (opts.apiKey !== undefined) {
      return opts.apiKey.trim() ? { ok: true, key: opts.apiKey } : { ok: false, detail: `${XAI_SECRET} not set (key was an empty string)` };
    }
    const r = resolveSecret(XAI_SECRET, opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  const effortIfOffered = (key: string): LanguageModelMiddleware => ({
    specificationVersion: "v4",
    async transformParams({ params }) {
      if (params.reasoning !== "low" || THINKS_LITTLE.has(opts.model)) return params;
      const offered = await offeredEfforts(opts.model, key, opts.fetch ?? globalThis.fetch, params.abortSignal);
      return offered?.includes("low") ? params : { ...params, reasoning: "provider-default" };
    },
  });

  return createAiSdkClient({
    ref: { provider: "xai", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    async deeper(stop) {
      const key = resolveKey();
      const offered = key.ok ? await offeredEfforts(opts.model, key.key, opts.fetch ?? globalThis.fetch, stop) : undefined;
      return offered && deeperEfforts(offered, offered.includes("low") ? "low" : VENDOR_DEFAULT);
    },
    providerOptions: { xai: REQUEST_OPTIONS },
    classifyError: classifyXaiError,
    chargedUsd: chargedByXai,
    search: SEARCH,
    onKeyRefused: () => forgetResolved(XAI_SECRET, opts.resolverOpts),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model(patience) {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[xai-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key || cached.patience !== patience) {
        cached = {
          key: key.key,
          patience,
          provider: createXai({ apiKey: key.key, baseURL: XAI_BASE_URL, fetch: withHttpStatusLog("xai", withStallWatch(opts.fetch, opts.stall, patience)) }),
        };
      }
      return { ok: true, model: wrapLanguageModel({ model: cached.provider.responses(opts.model), middleware: effortIfOffered(key.key) }) };
    },
  });
}
