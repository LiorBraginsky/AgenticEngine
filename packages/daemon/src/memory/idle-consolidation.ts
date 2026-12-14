/**
 * Distill a thread once it goes quiet, without waiting for a dismiss.
 *
 * The overlay keeps one socket and one thread for as long as it runs (one ongoing conversation), so
 * distillation on dismiss alone left most conversations undistilled (memory audit 2026-12-10).
 * After each finished turn the thread's timer restarts; when it fires, the thread is consolidated
 * WITHOUT being dismissed (it stays active and can keep talking). The distiller is incremental and
 * idempotent (watermarks + skip guard), so a later idle or dismiss distills only the new tail.
 *
 * AGENTIC_MEMORY_IDLE_MS sets the delay (default 3 minutes); 0 turns it off.
 */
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
    /** Consolidate one thread (never throws out: the caller's promise is caught here). */
    private readonly consolidate: (threadId: string) => Promise<void>,
  ) {}

  /** A turn on this thread finished: (re)start its idle timer. */
  touch(threadId: string): void {
    if (this.idleMs <= 0 || this.stopped) return;
    this.cancel(threadId);
    const timer = setTimeout(() => {
      this.timers.delete(threadId);
      this.consolidate(threadId).catch((err: unknown) => {
        console.error("[memory] idle distill failed (non-fatal):", err instanceof Error ? err.message : "non-Error thrown");
      });
    }, this.idleMs);
    (timer as { unref?: () => void }).unref?.(); // never keeps a test or a stopping process alive
    this.timers.set(threadId, timer);
  }

  /** A turn started on this thread, or it is being dismissed: no idle distill now. */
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
