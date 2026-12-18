/**
 * fact-view — pure display helpers for a fact. Spec ruling 2026-07-02: expiry/confidence shown
 * ONLY when non-default (display-only; no scoring/decay/editing).
 */
import type { DistilledFactView } from "./types.js";

export function shouldShowExpiry(f: Pick<DistilledFactView, "expiry">): boolean {
  return f.expiry !== null && f.expiry !== undefined;
}
export function shouldShowConfidence(f: Pick<DistilledFactView, "confidence">): boolean {
  return f.confidence !== 1;
}

export function formatTs(ts: number | null | undefined): string {
  if (ts === null || ts === undefined) return "—";
  const n = typeof ts === "number" ? ts : Number(ts);
  return Number.isNaN(n) ? String(ts) : new Date(n).toLocaleString();
}
