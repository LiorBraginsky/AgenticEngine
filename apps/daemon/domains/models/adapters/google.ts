/**
 * google.ts — Google Gemini adapter on the Vercel AI SDK (Phase 2 spec S2d).
 *
 * Key: an explicit `apiKey`, else the Keychain account GOOGLE_API_KEY (`keychain-set google`).
 * Thinking runs at the SDK's "low" level (every current Gemini text model supports it), so
 * replies stay fast and thinking tokens stay small. Gemini 3+ rejects a replayed function
 * call without its thought signature, so tool-call metadata is carried back (replay).
 */
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { resolveSecret, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { APICallError } from "ai";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, unwrapRetry } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";

/**
 * Gemini counts thinking tokens against maxOutputTokens. This much is added on the wire so
 * thinking at "low" cannot eat a small reply budget (brain 512, distiller). Paid only if used.
 */
export const GEMINI_THINKING_HEADROOM_TOKENS = 2048;

export interface GoogleClientOptions {
  /** Silence limits on the HTTP call (tests); defaults in stall-watch.ts. */
  stall?: StallWatchOptions;
  model: string;
  /** Set → used verbatim and the resolver is NOT called; "" → missing-key error (as Anthropic). */
  apiKey?: string | undefined;
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

/** Gemini answers a bad key with 400 + reason API_KEY_INVALID, not 401. */
function isInvalidKey(err: unknown): boolean {
  const e = unwrapRetry(err);
  if (!APICallError.isInstance(e) || e.statusCode !== 400 || !e.responseBody) return false;
  try {
    const body = JSON.parse(e.responseBody) as { error?: { details?: Array<{ reason?: unknown }> } };
    return (body.error?.details ?? []).some((d) => d.reason === "API_KEY_INVALID");
  } catch {
    return false;
  }
}

export function classifyGoogleError(err: unknown): { kind: ModelErrorKind; detail: string } {
  if (isInvalidKey(err)) return { kind: "auth", detail: STATUS_DETAIL.auth };
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

export function createGoogleModelClient(opts: GoogleClientOptions): ModelClient {
  let cached: { key: string; provider: ReturnType<typeof createGoogleGenerativeAI> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    if (opts.apiKey !== undefined) {
      return opts.apiKey.trim() ? { ok: true, key: opts.apiKey } : { ok: false, detail: "GOOGLE_API_KEY not set (key was an empty string)" };
    }
    const r = resolveSecret("GOOGLE_API_KEY", opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  return createAiSdkClient({
    ref: { provider: "google", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    replayToolCallMetadata: true,
    outputHeadroomTokens: GEMINI_THINKING_HEADROOM_TOKENS,
    classifyError: classifyGoogleError,
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[google-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = {
          key: key.key,
          provider: createGoogleGenerativeAI({ apiKey: key.key, fetch: withHttpStatusLog("google", withStallWatch(opts.fetch, opts.stall)) }),
        };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
