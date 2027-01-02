import { createOpenAI, openai, openaiModelCapabilities } from "@ai-sdk/openai";
import { z } from "zod";
import { forgetResolved, resolveSecret, type ResolveOpts } from "../../secrets/index.js";
import type { ModelClient, ModelErrorKind, VendorModelList } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { listRefusal } from "./list-refusal.js";
import { readItems } from "./read-list.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { deeperEfforts, EFFORTS, nearestEffort, type DeeperEfforts } from "./thinking.js";
import { flatPrice, type VendorSearch } from "./web-search.js";

export interface OpenAIClientOptions {
  model: string;
  apiKey?: string | undefined;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
}

// https://developers.openai.com/api/docs/guides/error-codes
export const OPENAI_LIMITS: LimitRules = {
  tooLong: { codes: ["context_length_exceeded"], message: /^request too large for .*tokens per min/i },
  noCredit: {
    codes: [
      "insufficient_quota",
      "credit_balance_exhausted",
      "organization_spend_limit_exceeded",
      "project_spend_limit_exceeded",
      "api_key_spend_limit_exceeded",
      "organization_usage_limit_exceeded",
    ],
  },
};

const SearchAction = z.object({ action: z.object({ type: z.literal("search") }) });
const SEARCH_USD = 0.01;

// https://developers.openai.com/api/docs/guides/tools-web-search
export const OPENAI_SEARCH: VendorSearch = {
  tools: { web_search: openai.tools.webSearch({ externalWebAccess: false }) },
  required: true,
  report({ toolResults }) {
    const searches = toolResults.filter((result) => SearchAction.safeParse(result).success).length;
    return { searches, usd: flatPrice(searches, SEARCH_USD) };
  },
};

export function classifyOpenAIError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const limit = limitError(err, OPENAI_LIMITS);
  if (limit) return limit;
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

export const OPENAI_BASE_URL = "https://api.openai.com/v1";

const Listed = z.object({ id: z.string(), created: z.number().positive().optional().catch(undefined) });
const TALKS = /^(?:ft:)?(?:gpt-|chat-|chatgpt-|o\d)/;
const OTHER_WORK = /(?:^|-)(?:audio|image|realtime|live|transcribe|translate|whisper|tts|instruct|search|deep-research)(?:-|$)/;
const TUNED_FOR = /(?<=^ft:[^:]*):.*$/;
const DATED = /-\d{4}-\d{2}-\d{2}$/;

// The reply does not say what a model is for: https://developers.openai.com/api/reference/resources/models/methods/list
export const OPENAI_MODELS: VendorModelList = {
  url: `${OPENAI_BASE_URL}/models`,
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  // It answers 401 to a good key too: https://platform.openai.com/docs/guides/error-codes
  refusal: listRefusal("openai", classifyOpenAIError, (_status, body) => /invalid_api_key|incorrect api key/i.test(body)),
  read(body) {
    const listed = readItems((body as { data?: unknown } | null)?.data, Listed);
    const ids = new Set(listed?.map((m) => m.id));
    return listed
      ?.filter((m) => TALKS.test(m.id) && !OTHER_WORK.test(m.id.replace(TUNED_FOR, "")) && !(DATED.test(m.id) && ids.has(m.id.replace(DATED, ""))))
      .map((m) => ({ id: m.id, name: m.id, ...(m.created !== undefined ? { created: m.created } : {}) }));
  },
};

// https://developers.openai.com/api/docs/guides/reasoning
export function openAIEfforts(model: string): DeeperEfforts | "always_same" {
  const known = openaiModelCapabilities(model) ?? openaiModelCapabilities(model.replace(DATED, ""));
  const offered = known === undefined ? EFFORTS : (known.endpoints.responses?.capabilities.reasoning.efforts ?? []);
  return deeperEfforts(offered, nearestEffort(offered, "low") ?? "low");
}

export function createOpenAIModelClient(opts: OpenAIClientOptions): ModelClient {
  let cached: { key: string; patience: number; provider: ReturnType<typeof createOpenAI> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    if (opts.apiKey !== undefined) {
      return opts.apiKey.trim() ? { ok: true, key: opts.apiKey } : { ok: false, detail: "OPENAI_API_KEY not set (key was an empty string)" };
    }
    const r = resolveSecret("OPENAI_API_KEY", opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  return createAiSdkClient({
    ref: { provider: "openai", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    deeper: async () => openAIEfforts(opts.model),
    providerOptions: { openai: { store: false } },
    classifyError: classifyOpenAIError,
    search: OPENAI_SEARCH,
    onKeyRefused: () => forgetResolved("OPENAI_API_KEY", opts.resolverOpts),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model(patience) {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[openai-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key || cached.patience !== patience) {
        cached = {
          key: key.key,
          patience,
          provider: createOpenAI({ apiKey: key.key, baseURL: OPENAI_BASE_URL, fetch: withHttpStatusLog("openai", withStallWatch(opts.fetch, opts.stall, patience)) }),
        };
      }
      return { ok: true, model: cached.provider.responses(opts.model) };
    },
  });
}
