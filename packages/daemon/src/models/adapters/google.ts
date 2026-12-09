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

export interface GoogleClientOptions {
  model: string;
  /** Truthy → used verbatim and the resolver is NOT called. */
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
    if (opts.apiKey) return { ok: true, key: opts.apiKey };
    const r = resolveSecret("GOOGLE_API_KEY", opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  return createAiSdkClient({
    ref: { provider: "google", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    replayToolCallMetadata: true,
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
          provider: createGoogleGenerativeAI({ apiKey: key.key, ...(opts.fetch ? { fetch: opts.fetch } : {}) }),
        };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
