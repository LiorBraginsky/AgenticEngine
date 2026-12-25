export const WORK_IDLE_MS = 5 * 60_000;
export const WORK_CALLS_MAX = 25;
export const WORK_BUDGET_MS = 180_000;

export type WorkState = "off" | "on" | "acting";

interface Grant {
  instance: string | undefined;
  usedAt: number;
}

const keyOf = (threadId: string, connectorId: string): string => JSON.stringify([threadId, connectorId]);

export class Work {
  onChange: ((state: WorkState) => void) | undefined;
  private readonly grants = new Map<string, Grant>();
  private acting = 0;
  private said = 0;
  private told: WorkState = "off";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  allow(threadId: string, connectorId: string, instance: string | undefined): void {
    this.grants.set(keyOf(threadId, connectorId), { instance, usedAt: this.now() });
    this.tell();
  }

  covers(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    const grant = threadId === undefined ? undefined : this.grants.get(keyOf(threadId, connectorId));
    return grant !== undefined && grant.instance === instance && this.now() - grant.usedAt < WORK_IDLE_MS;
  }

  async during<T>(threadId: string | undefined, connectorId: string, act: () => Promise<T>): Promise<T> {
    this.acting++;
    this.tell();
    try {
      return await act();
    } finally {
      this.acting--;
      const grant = threadId === undefined ? undefined : this.grants.get(keyOf(threadId, connectorId));
      if (grant) grant.usedAt = this.now();
      this.tell();
    }
  }

  get active(): boolean {
    return [...this.grants.values()].some((g) => this.now() - g.usedAt < WORK_IDLE_MS);
  }

  get turn(): number {
    return this.said;
  }

  userSpoke(): void {
    this.said++;
  }

  end(): void {
    this.said++;
    this.grants.clear();
    this.tell();
  }

  private tell(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.now();
    for (const [key, g] of this.grants) if (now - g.usedAt >= WORK_IDLE_MS && this.acting === 0) this.grants.delete(key);
    const last = Math.max(...[...this.grants.values()].map((g) => g.usedAt));
    if (this.grants.size > 0) {
      this.timer = setTimeout(() => this.tell(), Math.max(1_000, last + WORK_IDLE_MS - now));
      this.timer.unref?.();
    }
    const state: WorkState = this.grants.size === 0 ? "off" : this.acting > 0 ? "acting" : "on";
    if (state === this.told) return;
    this.told = state;
    this.onChange?.(state);
  }
}
