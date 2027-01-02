import type { ModelBilling } from "@agentic/contracts";
import { chatConnection } from "./adapters/chat/index.js";
import type { ModelClient, ModelRef, ModelRole, ModelUsage } from "./types.js";
import { UNKNOWN_USAGE } from "./types.js";

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function own<T>(table: Readonly<Record<string, T>> | undefined, model: string): T | undefined {
  return table && Object.hasOwn(table, model) ? table[model] : undefined;
}

function priceAt(provider: string, model: string, at: number): ModelPrice | undefined {
  const connection = chatConnection(provider);
  const change = own(connection?.priceChanges, model);
  return change && at >= change.fromUtc ? change.price : own(connection?.prices, model);
}

export function priceOf(provider: string, model: string, at: number = Date.now()): { inPrice: number; outPrice: number } | undefined {
  const price = priceAt(provider, model, at);
  return price && { inPrice: price.input, outPrice: price.output };
}

export type { ModelBilling } from "@agentic/contracts";

export function billingOf(ref: ModelRef): ModelBilling {
  if (ref.local) return "local";
  return chatConnection(ref.provider)?.access.kind === "sign-in" ? "plan" : "metered";
}

export function estimateUsd(ref: ModelRef, usage: ModelUsage, at: number = Date.now()): number | null {
  const billing = billingOf(ref);
  if (billing === "local") return 0;
  if (billing === "plan") return null;
  if (usage.chargedUsd !== undefined) return usage.chargedUsd;
  if (usage.searchUsd === null) return null;
  const price = priceAt(ref.provider, ref.model, at);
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
    ...(client.thinkingChoice ? { thinkingChoice: client.thinkingChoice } : {}),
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
