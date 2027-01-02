import { createGoogleGenerativeAI, googleModelCapabilities } from "@ai-sdk/google";
import { forgetResolved, resolveSecret, type ResolveOpts } from "../../secrets/index.js";
import type { ModelClient, ModelErrorKind, VendorModelList } from "../types.js";
import { APICallError } from "ai";
import { z } from "zod";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, unwrapRetry } from "./ai-sdk-client.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { limitError, type LimitRules } from "./limit-errors.js";
import { listRefusal } from "./list-refusal.js";
import { readItems } from "./read-list.js";
import { withStallWatch, type StallWatchOptions } from "./stall-watch.js";
import { deeperEfforts, nearestEffort } from "./thinking.js";

export const GEMINI_THINKING_HEADROOM_TOKENS = 2048;

export interface GoogleClientOptions {
  stall?: StallWatchOptions;
  model: string;
  apiKey?: string | undefined;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

const ErrorBody = z.object({ error: z.object({ details: z.array(z.object({ reason: z.unknown() })) }) });

function isInvalidKey(err: unknown): boolean {
  const e = unwrapRetry(err);
  if (!APICallError.isInstance(e) || e.statusCode !== 400 || !e.responseBody) return false;
  try {
    const body = ErrorBody.safeParse(JSON.parse(e.responseBody));
    return body.success && body.data.error.details.some((d) => d.reason === "API_KEY_INVALID");
  } catch {
    return false;
  }
}

// https://ai.google.dev/gemini-api/docs/generate-content/api-errors
const LIMITS: LimitRules = {
  tooLong: { codes: [], message: /input token count .*exceeds the maximum number of tokens/i },
  noCredit: { codes: [], message: /prepayment credits are depleted|exceeded its monthly spending cap/i },
};

export function classifyGoogleError(err: unknown): { kind: ModelErrorKind; detail: string } {
  if (isInvalidKey(err)) return { kind: "auth", detail: STATUS_DETAIL.auth };
  const limit = limitError(err, LIMITS);
  if (limit) return limit;
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status === undefined && isConnectionFailure(err)) return { kind: "unavailable", detail: "provider not reachable" };
  return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
}

const Listed = z.object({
  name: z.string(),
  displayName: z.string().max(300).optional().catch(undefined),
  inputTokenLimit: z.number().positive().optional().catch(undefined),
  supportedGenerationMethods: z.array(z.string()).optional().catch(undefined),
});
const OTHER_WORK = /(?:^|-)(?:image|nano-banana|omni|tts|transcribe|audio|live|decision|embedding|robotics|computer-use)(?:-|$)/;

// The reply marks neither tools nor models that draw or speak: https://ai.google.dev/api/models
export const GOOGLE_MODELS: VendorModelList = {
  url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
  headers: (key) => ({ "x-goog-api-key": key }),
  refusal: listRefusal("google", classifyGoogleError, (status, body) => status !== 403 || /reported as leaked/i.test(body)),
  read(body) {
    return readItems((body as { models?: unknown } | null)?.models, Listed)?.flatMap((m) => {
      const id = m.name.replace(/^models\//, "");
      if (!id.startsWith("gemini-") || OTHER_WORK.test(id) || m.supportedGenerationMethods?.includes("generateContent") !== true) return [];
      return [{ id, name: m.displayName ?? id, ...(m.inputTokenLimit !== undefined ? { contextTokens: m.inputTokenLimit } : {}) }];
    });
  },
};

export function createGoogleModelClient(opts: GoogleClientOptions): ModelClient {
  let cached: { key: string; patience: number; provider: ReturnType<typeof createGoogleGenerativeAI> } | null = null;

  function resolveKey(): { ok: true; key: string } | { ok: false; detail: string } {
    if (opts.apiKey !== undefined) {
      return opts.apiKey.trim() ? { ok: true, key: opts.apiKey } : { ok: false, detail: "GOOGLE_API_KEY not set (key was an empty string)" };
    }
    const r = resolveSecret("GOOGLE_API_KEY", opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  // https://ai.google.dev/gemini-api/docs/thinking
  const offered = googleModelCapabilities(opts.model)?.endpoints.generateContent?.capabilities.reasoning.efforts ?? ["low", "medium", "high"];
  const deeper = deeperEfforts(offered, nearestEffort(offered, "low") ?? "low");
  return createAiSdkClient({
    ref: { provider: "google", model: opts.model },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    reasoning: "low",
    deeper: async () => deeper,
    replayToolCallMetadata: true,
    outputHeadroomTokens: GEMINI_THINKING_HEADROOM_TOKENS,
    classifyError: classifyGoogleError,
    onKeyRefused: () => forgetResolved("GOOGLE_API_KEY", opts.resolverOpts),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model(patience) {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[google-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key || cached.patience !== patience) {
        cached = {
          key: key.key,
          patience,
          provider: createGoogleGenerativeAI({ apiKey: key.key, fetch: withHttpStatusLog("google", withStallWatch(opts.fetch, opts.stall, patience)) }),
        };
      }
      return { ok: true, model: cached.provider(opts.model) };
    },
  });
}
