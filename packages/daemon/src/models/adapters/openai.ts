/**
 * openai.ts — OpenAI adapter (first-party API key) on the Vercel AI SDK, Responses API.
 *
 * Key: an explicit `apiKey`, else the Keychain account OPENAI_API_KEY (`keychain-set openai`).
 * Requests go to the Responses API with `store: false`, so OpenAI keeps no copy of the
 * conversation for later retrieval. Tool calls and results are replayed inline; reasoning items
 * are not replayed (ModelMessage has no reasoning part), so reasoning restarts each tool round.
 * Known limit, accepted: the API takes the call either way. Reasoning runs at "low" so short
 * overlay replies stay fast.
 *
 * The same Responses adapter is the base for the ChatGPT sign-in vendor (spec S2c).
 */
import { createOpenAI } from "@ai-sdk/openai";
import { resolveSecret, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";

export interface OpenAIClientOptions {
  model: string;
  /** Set → used verbatim and the resolver is NOT called; "" → missing-key error (as Anthropic). */
  apiKey?: string | undefined;
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  /** Silence limits on the HTTP call (tests); defaults in stall-watch.ts. */
  stall?: StallWatchOptions;
}

export function classifyOpenAIError(err: unknown): { kind: ModelErrorKind; detail: string } {
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

/** Pinned so an OPENAI_BASE_URL in the environment can't send the Keychain key to another host. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

export function createOpenAIModelClient(opts: OpenAIClientOptions): ModelClient {
  let cached: { key: string; provider: ReturnType<typeof createOpenAI> } | null = null;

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
    providerOptions: { openai: { store: false } },
    classifyError: classifyOpenAIError,
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[openai-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = {
          key: key.key,
          provider: createOpenAI({ apiKey: key.key, baseURL: OPENAI_BASE_URL, fetch: withHttpStatusLog("openai", withStallWatch(opts.fetch, opts.stall)) }),
        };
      }
      return { ok: true, model: cached.provider.responses(opts.model) };
    },
  });
}
