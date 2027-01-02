import type { ThinkingLevel } from "@agentic/contracts";

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export type DeeperLevel = Exclude<ThinkingLevel, "quick">;
export type DeeperEfforts = Readonly<Record<DeeperLevel, Effort>> & { maxOutputTokens?: number };

export const DEEPER_HEADROOM_TOKENS: Readonly<Record<DeeperLevel, number>> = { balanced: 16_000, careful: 32_000 };
export const DEEPER_PATIENCE: Readonly<Record<DeeperLevel, number>> = { balanced: 3, careful: 5 };

const rank = (effort: string | undefined): number => EFFORTS.findIndex((e) => e === effort);

export function nearestEffort(offered: readonly string[], wanted: Effort): Effort | undefined {
  const known = EFFORTS.filter((e) => e !== "none" && offered.includes(e));
  return known.findLast((e) => rank(e) <= rank(wanted)) ?? known[0];
}

export function deeperEfforts(offered: readonly string[], today: Effort): DeeperEfforts | "always_same" {
  const known = EFFORTS.filter((e) => e !== "none" && offered.includes(e));
  const upTo = (most: number): Effort | undefined => known.findLast((e) => rank(e) <= most);
  const balanced = upTo(Math.max(rank("medium"), rank(today))) ?? known[0];
  if (balanced === undefined) return "always_same";
  const careful = upTo(Math.min(rank("xhigh"), Math.max(rank("high"), rank(balanced) + 1))) ?? balanced;
  if (rank(careful) <= rank(today)) return "always_same";
  return { balanced, careful };
}
