/**
 * Per-call cost record (ADR-0019 §6; Phase 2 spec S1).
 *
 * Every model call produces exactly one record: role, provider, model, token
 * counts, estimated USD, latency, ok. NEVER prompt text or user content.
 */
import type { ModelClient, ModelRef, ModelRole, ModelUsage } from "./types.js";
import { ZERO_USAGE } from "./types.js";

/** USD per million tokens (vendor list prices, checked 2026-12-09; Anthropic cache write = 1.25x input). */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Keyed by `${provider}:${model}`. An unknown model costs `null` (raw tokens are still recorded).
 * Flat base-tier prices: a long-context surcharge tier (e.g. Haiku 5.5 above 100K prompt
 * tokens) is not modelled, so estUsd runs low for very large prompts.
 */
export const PRICE_TABLE: Readonly<Record<string, ModelPrice>> = {
  "anthropic:claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "anthropic:claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "anthropic:claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  // Gemini paid-tier list prices (ai.google.dev pricing, checked 2026-12-09). The free tier
  // bills 0, so estUsd is what the same traffic would cost on a paid key. Caching is implicit
  // (no write charge). gemini-3.8-flash doubles from 2027-01-01 (1.5 / 7.5 / 0.15).
  "google:gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 },
  "google:gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  "google:gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  // OpenAI list prices (OpenAI model pages via benchlm.ai, checked 2026-12-09). Cache writes on
  // the GPT-6 tiers bill 1.25x input; above 272K input tokens the whole request bills higher.
  "openai:gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "openai:gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  "openai:gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

/** Vendors billed to the user's own plan (ChatGPT sign-in): no per-token price applies. */
const PLAN_BILLED: ReadonlySet<string> = new Set(["chatgpt"]);

export function estimateUsd(ref: ModelRef, usage: ModelUsage): number | null {
  if (ref.local) return 0; // runs on this machine
  if (PLAN_BILLED.has(ref.provider)) return null; // paid by the plan, not per token (spec S2 terms)
  const price = PRICE_TABLE[`${ref.provider}:${ref.model}`];
  if (!price) return null;
  const usd =
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000; // micro-dollar precision
}

export interface CostRecord {
  ts: number;
  role: ModelRole;
  provider: string;
  model: string;
  /** Named endpoint (openai-compat), when the vendor has one. */
  endpoint?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estUsd: number | null;
  /** "plan": counted against the user's subscription (ChatGPT sign-in), not billed per token. */
  billing?: "plan";
  latencyMs: number;
  ok: boolean;
}

export type CostSink = (record: CostRecord) => void;

/** Default sink: one structured log line per call. Contains no prompt or user content. */
export const logCostSink: CostSink = (r) => {
  console.log("[model-cost]", JSON.stringify(r));
};

/**
 * Wrap any ModelClient so every call emits one CostRecord, success or failure.
 * Vendor-agnostic: works for every adapter. `now` is injectable for tests.
 */
export function withCostRecording(
  client: ModelClient,
  role: ModelRole,
  sink: CostSink = logCostSink,
  now: () => number = Date.now,
): ModelClient {
  return {
    ref: client.ref,
    capabilities: client.capabilities,
    async *stream(req, signal) {
      const started = now();
      let usage: ModelUsage = ZERO_USAGE;
      let ok = false;
      try {
        for await (const ev of client.stream(req, signal)) {
          if (ev.type === "done") {
            usage = ev.usage;
            ok = true;
          }
          yield ev;
        }
      } finally {
        sink({
          ts: started,
          role,
          provider: client.ref.provider,
          model: client.ref.model,
          ...(client.ref.endpoint ? { endpoint: client.ref.endpoint } : {}),
          ...usage,
          estUsd: estimateUsd(client.ref, usage),
          ...(PLAN_BILLED.has(client.ref.provider) ? { billing: "plan" as const } : {}),
          latencyMs: now() - started,
          ok,
        });
      }
    },
  };
}
