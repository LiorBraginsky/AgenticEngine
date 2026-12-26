import type { ModelBilling } from "@agentic/contracts";
import type { ModelClient, ModelRef, ModelRole, ModelUsage } from "./types.js";
import { UNKNOWN_USAGE } from "./types.js";

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const PRICE_TABLE: Readonly<Record<string, ModelPrice>> = {
  "anthropic:claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "anthropic:claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "anthropic:claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "anthropic:claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "anthropic:claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "anthropic:claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "anthropic:claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  "google:gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 },
  "google:gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  "google:gemini-helium": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 },
  "google:gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
  "google:gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
  "google:gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  "openai:gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "openai:gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  "openai:gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "openai:gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
};

// https://ai.google.dev/gemini-api/docs/pricing
const PRICE_CHANGES: Readonly<Record<string, { fromUtc: number; price: ModelPrice }>> = {
  "google:gemini-3.8-flash": { fromUtc: Date.UTC(2027, 0, 1), price: { input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 0 } },
  "google:gemini-4-hydrogen": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.875 } },
  "google:gemini-helium": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.875 } },
  "google:gemini-4-neon": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 3.75 } },
  "google:gemini-4-carbon": { fromUtc: Date.UTC(2027, 0, 12), price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
};

function priceAt(key: string, at: number): ModelPrice | undefined {
  const change = PRICE_CHANGES[key];
  return change && at >= change.fromUtc ? change.price : PRICE_TABLE[key];
}

export function priceOf(provider: string, model: string, at: number = Date.now()): { inPrice: number; outPrice: number } | undefined {
  const price = priceAt(`${provider}:${model}`, at);
  return price && { inPrice: price.input, outPrice: price.output };
}

const PLAN_BILLED: ReadonlySet<string> = new Set(["chatgpt"]);

export type { ModelBilling } from "@agentic/contracts";

export function billingOf(ref: ModelRef): ModelBilling {
  if (ref.local) return "local";
  return PLAN_BILLED.has(ref.provider) ? "plan" : "metered";
}

export function estimateUsd(ref: ModelRef, usage: ModelUsage, at: number = Date.now()): number | null {
  const billing = billingOf(ref);
  if (billing === "local") return 0;
  if (billing === "plan") return null;
  if (usage.chargedUsd !== undefined) return usage.chargedUsd;
  if (usage.searchUsd === null) return null;
  const price = priceAt(`${ref.provider}:${ref.model}`, at);
  if (!price) return null;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  if (inputTokens === null || outputTokens === null || cacheReadTokens === null || cacheWriteTokens === null) return null;
  const usd =
    (inputTokens * price.input +
      outputTokens * price.output +
      cacheReadTokens * price.cacheRead +
      cacheWriteTokens * price.cacheWrite) /
      1_000_000 +
    (usage.searchUsd ?? 0);
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export interface CostRecord {
  ts: number;
  role: ModelRole;
  provider: string;
  model: string;
  endpoint?: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  estUsd: number | null;
  billing?: "plan";
  latencyMs: number;
  ok: boolean;
}

export type CostSink = (record: CostRecord) => void;

export const logCostSink: CostSink = (r) => {
  console.log("[model-cost]", JSON.stringify(r));
};

export function withCostRecording(
  client: ModelClient,
  role: ModelRole,
  sink: CostSink = logCostSink,
  now: () => number = Date.now,
): ModelClient {
  return {
    ref: client.ref,
    capabilities: client.capabilities,
    ...(client.webSearch ? { webSearch: true } : {}),
    ...(client.taskRefusal ? { taskRefusal: client.taskRefusal } : {}),
    ...(client.taskPlan ? { taskPlan: client.taskPlan } : {}),
    async *stream(req, signal) {
      const started = now();
      let usage: ModelUsage = UNKNOWN_USAGE;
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
          estUsd: estimateUsd(client.ref, usage, started),
          ...(billingOf(client.ref) === "plan" ? { billing: "plan" as const } : {}),
          latencyMs: now() - started,
          ok,
        });
      }
    },
  };
}
