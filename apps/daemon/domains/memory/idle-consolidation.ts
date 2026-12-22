export const DEFAULT_MEMORY_IDLE_MS = 3 * 60_000;

export function memoryIdleMsFromEnv(env: Record<string, string | undefined>): number {
  const raw = env["AGENTIC_MEMORY_IDLE_MS"];
  if (raw === undefined || raw.trim() === "") return DEFAULT_MEMORY_IDLE_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MEMORY_IDLE_MS;
}

export class IdleConsolidator {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(
    private readonly idleMs: number,
    private readonly consolidate: (threadId: string) => Promise<void>,
  ) {}

  touch(threadId: string): void {
    if (this.idleMs <= 0 || this.stopped) return;
    this.cancel(threadId);
    const timer = setTimeout(() => {
      this.timers.delete(threadId);
      this.consolidate(threadId).catch((err: unknown) => {
        console.error("[memory] idle distill failed (non-fatal):", err instanceof Error ? err.message : "non-Error thrown");
      });
    }, this.idleMs);
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(threadId, timer);
  }

  cancel(threadId: string): void {
    const t = this.timers.get(threadId);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(threadId);
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
