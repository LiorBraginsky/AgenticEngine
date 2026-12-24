import { anthropicModelCapabilities, createAnthropic } from "@ai-sdk/anthropic";
import { forgetResolved, resolveAnthropicKey, type ResolveOpts } from "../../secrets/index.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, kindForStatus } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";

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

export function classifyAnthropicError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const limit = limitError(err, LIMITS);
  if (limit) return limit;
  const kind = kindForStatus(errorStatus(err) ?? statusOf(err));
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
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

export function leastThinking(model: string): { type: "disabled" } | { type: "between_tools" } | undefined {
  const reasoning = anthropicModelCapabilities(model)?.endpoints.messages.capabilities.reasoning;
  if (!reasoning || reasoning.canDisable) return { type: "disabled" };
  return reasoning.betweenTools ? { type: "between_tools" } : undefined;
}

export function createAnthropicModelClient(opts: AnthropicClientOptions): ModelClient {
  let cached: { key: string; provider: ReturnType<typeof createAnthropic> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    const resolved = opts.apiKey !== undefined
      ? { ok: true as const, key: opts.apiKey }
      : resolveAnthropicKey(opts.resolverOpts);
    if (!resolved.ok) return { ok: false, detail: resolved.fixHint };
    return resolved.key.trim() ? { ok: true, key: resolved.key } : { ok: false, detail: EMPTY_KEY_DETAIL };
  }

  const thinking = leastThinking(opts.model);
  return createAiSdkClient({
    ref: { provider: "anthropic", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: true },
    ...(thinking ? { providerOptions: { anthropic: { thinking } } } : {}),
    systemCacheOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    classifyError: classifyAnthropicError,
    onKeyRefused: () => forgetResolved("ANTHROPIC_API_KEY", opts.resolverOpts),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[anthropic-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = { key: key.key, provider: createAnthropic({ apiKey: key.key, baseURL: ANTHROPIC_BASE_URL, fetch: withHttpStatusLog("anthropic", withStallWatch(opts.fetch, opts.stall)) }) };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
