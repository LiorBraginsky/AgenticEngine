/**
 * anthropic.ts — Anthropic adapter on the Vercel AI SDK (Phase 2 spec S1).
 *
 * Key resolution is unchanged from the pre-S1 provider: an explicit `apiKey`
 * wins (resolver not called); otherwise `resolveAnthropicKey` (Keychain, or
 * `.env` in dev). Error details keep the pre-S1 strings the overlay and tests rely on.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { resolveAnthropicKey, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { createAiSdkClient, errorStatus } from "./ai-sdk-client.js";

export interface AnthropicClientOptions {
  model: string;
  /** Truthy → used verbatim and the resolver is NOT called. "" → missing-key error. */
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
}

export function classifyAnthropicError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const status = errorStatus(err) ?? statusOf(err);
  if (status === 401 || status === 403) return { kind: "auth", detail: "invalid/missing API key" };
  if (status === 429) return { kind: "rate_limit", detail: "rate limited" };
  if (status === 400) return { kind: "bad_request", detail: "provider rejected the request" };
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

export function createAnthropicModelClient(opts: AnthropicClientOptions): ModelClient {
  let cached: { key: string; provider: ReturnType<typeof createAnthropic> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    if (opts.apiKey !== undefined && opts.apiKey !== null) {
      return opts.apiKey.trim()
        ? { ok: true, key: opts.apiKey }
        : { ok: false, detail: "ANTHROPIC_API_KEY not set (tried: none — key was empty string)" };
    }
    const resolved = resolveAnthropicKey(opts.resolverOpts);
    if (resolved.ok && resolved.key.trim()) return { ok: true, key: resolved.key };
    return { ok: false, detail: resolved.ok ? "ANTHROPIC_API_KEY not set (tried: none — key was empty string)" : resolved.fixHint };
  }

  return createAiSdkClient({
    ref: { provider: "anthropic", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: true },
    providerOptions: { anthropic: { thinking: { type: "disabled" } } },
    systemCacheOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    classifyError: classifyAnthropicError,
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[anthropic-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = { key: key.key, provider: createAnthropic({ apiKey: key.key, ...(opts.fetch ? { fetch: opts.fetch } : {}) }) };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
