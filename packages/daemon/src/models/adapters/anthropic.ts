/**
 * anthropic.ts — Anthropic adapter on the Vercel AI SDK (Phase 2 spec S1).
 *
 * Key resolution is unchanged from the pre-S1 provider: an explicit `apiKey`
 * wins (resolver not called); otherwise `resolveAnthropicKey` (Keychain, or
 * `.env` in dev). Error details keep the pre-S1 strings the overlay and tests rely on.
 */
import { anthropicModelCapabilities, createAnthropic } from "@ai-sdk/anthropic";
import { resolveAnthropicKey, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, kindForStatus } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";

export interface AnthropicClientOptions {
  /** Silence limits on the HTTP call (tests); defaults in stall-watch.ts. */
  stall?: StallWatchOptions;
  model: string;
  /** Truthy → used verbatim and the resolver is NOT called. "" → missing-key error. */
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  /** Request deadline override (tests); default DEFAULT_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
}

const EMPTY_KEY_DETAIL = "ANTHROPIC_API_KEY not set (tried: none — key was empty string)";

export function classifyAnthropicError(err: unknown): { kind: ModelErrorKind; detail: string } {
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

/** Pinned so an ANTHROPIC_BASE_URL in the environment can't send the Keychain key to another host. */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

/**
 * The least thinking the model accepts: short overlay replies need none. The AI SDK's own model
 * table says which form that is, so we never send an option it has to rewrite (it warned on every
 * request). An unlisted model gets `disabled`, as before; the SDK resolves it by family.
 */
export function leastThinking(model: string): { type: "disabled" } | { type: "between_tools" } | undefined {
  const reasoning = anthropicModelCapabilities(model)?.endpoints.messages.capabilities.reasoning;
  if (!reasoning || reasoning.canDisable) return { type: "disabled" };
  return reasoning.betweenTools ? { type: "between_tools" } : undefined; // undefined: always adaptive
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
