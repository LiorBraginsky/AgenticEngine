import { anthropic, anthropicModelCapabilities, createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { forgetResolved, resolveAnthropicKey, type ResolveOpts } from "../../secrets/index.js";
import type { ModelClient, ModelErrorKind, VendorModelList } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, kindForStatus } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { listRefusal } from "./list-refusal.js";
import { readItems } from "./read-list.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { deeperEfforts, type DeeperEfforts, type Effort } from "./thinking.js";
import { flatPrice, type VendorSearch } from "./web-search.js";

export interface AnthropicClientOptions {
  stall?: StallWatchOptions;
  model: string;
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

const EMPTY_KEY_DETAIL = "ANTHROPIC_API_KEY not set (tried: none — key was empty string)";

// https://platform.claude.com/docs/en/api/errors
// https://platform.claude.com/docs/en/api/rate-limits
const LIMITS: LimitRules = {
  tooLong: { codes: ["request_too_large"], message: /^(?:prompt is too long|.*exceed context limit)/i },
  noCredit: {
    codes: ["billing_error", "enforced_spend_limit_reached"],
    message: /credit balance is too low|^you have reached your specified (workspace )?api usage limits/i,
  },
};

const SearchUsage = z.object({ server_tool_use: z.object({ web_search_requests: z.number().int().nonnegative() }) });
const SEARCH_USD = 0.01;
const MAX_SEARCHES = 5;

// https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
const SEARCH: VendorSearch = {
  tools: { web_search: anthropic.tools.webSearch_20250305({ maxUses: MAX_SEARCHES }) },
  report({ usage }) {
    const parsed = SearchUsage.safeParse(usage);
    const searches = parsed.success ? parsed.data.server_tool_use.web_search_requests : null;
    return { searches, usd: flatPrice(searches, SEARCH_USD) };
  },
  pausedReason: "pause_turn",
  failureKind: (error) => (JSON.stringify(error)?.includes("too_many_requests") ? "rate_limit" : "unavailable"),
};

export function classifyAnthropicError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const limit = limitError(err, LIMITS);
  if (limit) return limit;
  const status = errorStatus(err) ?? statusOf(err);
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (err instanceof Error && err.name === "AI_LoadAPIKeyError") return { kind: "auth", detail: "invalid/missing API key" };
  return { kind: "unavailable", detail: "provider unavailable" };
}

function statusOf(err: unknown): number | undefined {
  if (err !== null && typeof err === "object" && "status" in err) {
    const s = (err as { status: unknown }).status;
    return typeof s === "number" ? s : undefined;
  }
  return undefined;
}

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

const Listed = z.object({
  id: z.string(),
  display_name: z.string().max(300).optional().catch(undefined),
  created_at: z.string().optional().catch(undefined),
  lifecycle: z.string().optional().catch(undefined),
  max_input_tokens: z.number().positive().optional().catch(undefined),
  capabilities: z.object({ image_input: z.object({ supported: z.boolean() }) }).optional().catch(undefined),
});

// https://platform.claude.com/docs/en/api/models/list
export const ANTHROPIC_MODELS: VendorModelList = {
  url: `${ANTHROPIC_BASE_URL}/models?limit=1000`,
  headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  refusal: listRefusal("anthropic", classifyAnthropicError),
  read(body) {
    return readItems((body as { data?: unknown } | null)?.data, Listed)
      ?.filter((m) => m.lifecycle === undefined || m.lifecycle === "active")
      .map((m) => {
        const created = Date.parse(m.created_at ?? "") / 1000;
        return {
          id: m.id,
          name: m.display_name ?? m.id,
          ...(created > 0 ? { created } : {}),
          ...(m.max_input_tokens !== undefined ? { contextTokens: m.max_input_tokens } : {}),
          ...(m.capabilities?.image_input.supported ? { images: true } : {}),
        };
      });
  },
};

export const ALWAYS_THINKING_HEADROOM_TOKENS = 16_000;

export type LeastThinking = { thinking: { type: "disabled" } | { type: "between_tools" } } | { effort: "low" } | undefined;

// https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide.md
export function leastThinking(model: string): LeastThinking {
  const reasoning = anthropicModelCapabilities(model)?.endpoints.messages.capabilities.reasoning;
  if (reasoning?.canDisable) return { thinking: { type: "disabled" } };
  if (reasoning?.betweenTools) return { thinking: { type: "between_tools" } };
  return reasoning?.efforts?.some((e) => e === "low") ? { effort: "low" } : undefined;
}

const VENDOR_DEFAULT_EFFORT = "high";

// https://platform.claude.com/docs/en/build-with-claude/effort
export function deeperThinking(model: string): DeeperEfforts | "always_same" {
  const reasoning = anthropicModelCapabilities(model)?.endpoints.messages.capabilities.reasoning;
  if (!reasoning?.adaptive) return "always_same";
  const sendsNoEffortToday = !reasoning.canDisable && reasoning.betweenTools;
  return deeperEfforts(reasoning.efforts ?? [], sendsNoEffortToday ? VENDOR_DEFAULT_EFFORT : "low");
}

// https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages#limitations
const SYSTEM_IN_MESSAGES = /^claude-(?:opus-(?:4-8|5)|sonnet-5-5|haiku-5-5|fable-5)(?:-|$)/;

export function createAnthropicModelClient(opts: AnthropicClientOptions): ModelClient {
  let cached: { key: string; patience: number; provider: ReturnType<typeof createAnthropic> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    const resolved = opts.apiKey !== undefined
      ? { ok: true as const, key: opts.apiKey }
      : resolveAnthropicKey(opts.resolverOpts);
    if (!resolved.ok) return { ok: false, detail: resolved.fixHint };
    return resolved.key.trim() ? { ok: true, key: resolved.key } : { ok: false, detail: EMPTY_KEY_DETAIL };
  }

  const least = leastThinking(opts.model);
  const systemInMessages = SYSTEM_IN_MESSAGES.test(opts.model);
  const inMessages = systemInMessages ? { midConversationSystemMessages: true } : {};
  const deeper = deeperThinking(opts.model);
  return createAiSdkClient({
    ref: { provider: "anthropic", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: true },
    providerOptions: { anthropic: { ...least, ...inMessages } },
    deeper: async () => deeper,
    effortOptions: (effort: Effort) => ({ anthropic: { thinking: { type: "adaptive" }, effort, ...inMessages } }),
    systemInMessages,
    ...(least === undefined || "effort" in least ? { outputHeadroomTokens: ALWAYS_THINKING_HEADROOM_TOKENS } : {}),
    cacheOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    classifyError: classifyAnthropicError,
    search: SEARCH,
    onKeyRefused: () => forgetResolved("ANTHROPIC_API_KEY", opts.resolverOpts),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model(patience) {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[anthropic-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key || cached.patience !== patience) {
        cached = { key: key.key, patience, provider: createAnthropic({ apiKey: key.key, baseURL: ANTHROPIC_BASE_URL, fetch: withHttpStatusLog("anthropic", withStallWatch(opts.fetch, opts.stall, patience)) }) };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
