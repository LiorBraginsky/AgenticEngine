import type { UsageRow } from "@agentic/contracts";

export interface UsageSum {
  calls: number;
  tokens: UsageRow["tokens"];
  usd: number | null;
  unknownCost: number;
  billings: ReadonlySet<UsageRow["billing"]>;
}

const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

export function sumUsage(rows: readonly UsageRow[]): UsageSum {
  const paid = rows.filter((r) => r.billing === "metered");
  const known = (k: "input" | "output" | "cacheRead" | "cacheWrite"): number | null => rows.reduce<number | null>((n, r) => plus(n, r.tokens[k]), null);
  return {
    calls: rows.reduce((n, r) => n + r.calls, 0),
    tokens: {
      input: known("input"),
      output: known("output"),
      cacheRead: known("cacheRead"),
      cacheWrite: known("cacheWrite"),
      unknownCalls: rows.reduce((n, r) => n + r.tokens.unknownCalls, 0),
    },
    usd: paid.reduce<number | null>((n, r) => plus(n, r.cost.usd), null),
    unknownCost: paid.reduce((n, r) => n + r.cost.unknownCalls, 0),
    billings: new Set(rows.map((r) => r.billing)),
  };
}

const count = (n: number): string => n.toLocaleString("en-US");
export const calls = (n: number): string => `${count(n)} ${n === 1 ? "call" : "calls"}`;

export const usdText = (usd: number): string =>
  usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const aboutUsd = (usd: number): string =>
  usd > 0 && usd < 0.01 ? "Less than $0.01" : `About ${usdText(usd)}`;

export function costOf({ billings, usd }: UsageSum): string {
  if (billings.has("metered")) return usd === null ? "Cost unknown" : aboutUsd(usd);
  if (billings.has("plan")) return billings.has("local") ? "In your plan or free" : "In your plan";
  return "Free, on this Mac";
}

export const missingCost = (s: UsageSum): string | null => (s.usd !== null && s.unknownCost > 0 ? `plus ${calls(s.unknownCost)} with unknown cost` : null);

export function tokensOf({ tokens: { input, output, cacheRead, cacheWrite, unknownCalls } }: UsageSum): string {
  const total = [input, output, cacheRead, cacheWrite].reduce(plus, null);
  if (total === null) return "tokens unknown";
  return `${count(total)} tokens${unknownCalls > 0 ? `, ${calls(unknownCalls)} unknown` : ""}`;
}

export function detailOf(sum: UsageSum): string {
  const { cacheRead, cacheWrite } = sum.tokens;
  return [calls(sum.calls), tokensOf(sum), cacheRead ? `${count(cacheRead)} from cache` : null, cacheWrite ? `${count(cacheWrite)} saved to cache` : null, missingCost(sum)]
    .filter((t) => t !== null)
    .join(" · ");
}
