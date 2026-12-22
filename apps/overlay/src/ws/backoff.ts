export interface BackoffConfig {
  baseMs: number;
  capMs: number;
  random: () => number;
}

export const DEFAULT_BACKOFF: Omit<BackoffConfig, "random"> = { baseMs: 500, capMs: 10_000 };

export function backoffCeilingMs(attempt: number, baseMs: number, capMs: number): number {
  const exp = baseMs * 2 ** attempt;
  return Number.isFinite(exp) ? Math.min(capMs, exp) : capMs;
}

export function backoffDelayMs(attempt: number, cfg: BackoffConfig): number {
  return Math.floor(cfg.random() * backoffCeilingMs(attempt, cfg.baseMs, cfg.capMs));
}
