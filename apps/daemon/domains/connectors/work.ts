import type { SendPlace } from "./approvals.js";

export const WORK_IDLE_MS = 5 * 60_000;
export const WORK_CALLS_MAX = 25;
export const WORK_BUDGET_MS = 180_000;

export type WorkState = "off" | "on" | "acting";

interface Grant {
  connectorId: string;
  instance: string | undefined;
  usedAt: number;
}

const keyOf = (threadId: string, connectorId: string): string => JSON.stringify([threadId, connectorId]);

export class Work {
  onChange: ((state: WorkState) => void) | undefined;
  onStop: (() => void) | undefined;
  onEnd: ((connectorIds: string[]) => void) | undefined;
  private readonly grants = new Map<string, Grant>();
  private readonly chats = new Set<string>();
  private readonly acting = new Map<string, number>();
  private stops = 0;
  private said = 0;
  private told: WorkState = "off";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  allow(threadId: string, connectorId: string, instance: string | undefined): void {
    this.grants.set(keyOf(threadId, connectorId), { connectorId, instance, usedAt: this.now() });
    this.tell();
  }

  allowSending(threadId: string, connectorId: string, instance: string | undefined, { id, line }: SendPlace): void {
    this.chats.add(JSON.stringify([threadId, connectorId, instance, id, line]));
  }

  coversSending(threadId: string | undefined, connectorId: string, instance: string | undefined, { id, line }: SendPlace): boolean {
    return this.covers(threadId, connectorId, instance) && this.chats.has(JSON.stringify([threadId, connectorId, instance, id, line]));
  }

  covers(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    const grant = threadId === undefined ? undefined : this.grants.get(keyOf(threadId, connectorId));
    return grant !== undefined && grant.instance === instance && this.now() - grant.usedAt < WORK_IDLE_MS;
  }

  async during<T>(threadId: string | undefined, connectorId: string, act: () => Promise<T>): Promise<T> {
    const key = threadId === undefined ? undefined : keyOf(threadId, connectorId);
    const old = key === undefined ? undefined : this.grants.get(key);
    if (key !== undefined && old && this.now() - old.usedAt >= WORK_IDLE_MS) this.grants.delete(key);
    this.acting.set(connectorId, (this.acting.get(connectorId) ?? 0) + 1);
    this.tell();
    try {
      return await act();
    } finally {
      const left = (this.acting.get(connectorId) ?? 1) - 1;
      if (left > 0) this.acting.set(connectorId, left);
      else this.acting.delete(connectorId);
      const grant = key === undefined ? undefined : this.grants.get(key);
      if (grant) grant.usedAt = this.now();
      this.tell();
    }
  }

  get active(): boolean {
    return this.acting.size > 0 || [...this.grants.values()].some((g) => this.now() - g.usedAt < WORK_IDLE_MS);
  }

  get canEnd(): boolean {
    return this.active || this.chats.size > 0;
  }

  get turn(): number {
    return this.said;
  }

  get ended(): number {
    return this.stops;
  }

  userSpoke(): void {
    this.said++;
  }

  end(): void {
    this.said++;
    this.stops++;
    this.onStop?.();
    const used = new Set([...this.acting.keys(), ...[...this.grants.values()].map((g) => g.connectorId)]);
    this.grants.clear();
    this.chats.clear();
    if (used.size > 0) this.onEnd?.([...used]);
    this.tell();
  }

  private tell(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.now();
    for (const [key, g] of this.grants) if (now - g.usedAt >= WORK_IDLE_MS && this.acting.size === 0) this.grants.delete(key);
    const last = Math.max(...[...this.grants.values()].map((g) => g.usedAt));
    if (this.grants.size > 0) {
      this.timer = setTimeout(() => this.tell(), Math.max(1_000, last + WORK_IDLE_MS - now));
      this.timer.unref?.();
    }
    const state: WorkState = this.acting.size > 0 ? "acting" : this.grants.size > 0 ? "on" : "off";
    if (state === this.told) return;
    this.told = state;
    this.onChange?.(state);
  }
}
