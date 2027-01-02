import type { WorkPlace } from "@agentic/contracts";
import { AskedIn } from "./asked-in.js";
import { Interruptions, type Since } from "./interruptions.js";
import { Permissions, WORK_IDLE_MS } from "./permissions.js";

export { WORK_IDLE_MS } from "./permissions.js";
export const WORK_CALLS_MAX = 25;
export const WORK_BUDGET_MS = 180_000;

export type WorkState = "off" | "on" | "acting";

export class Work {
  onChange: ((state: WorkState) => void) | undefined;
  onPlace: ((rect: WorkPlace) => void) | undefined;
  onStop: (() => void) | undefined;
  onEnd: ((connectorIds: string[]) => void) | undefined;
  private readonly permissions: Permissions;
  private readonly interruptions = new Interruptions();
  private readonly acting = new Map<string, number>();
  private readonly stopped = new Set<string>();
  private readonly places = new Map<string, AskedIn>();
  private told: WorkState = "off";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly clock: () => number = Date.now) {
    this.permissions = new Permissions(clock);
  }

  allow(threadId: string, connectorId: string, instance: string | undefined, onItsOwn = false): void {
    this.permissions.allow(threadId, connectorId, instance, onItsOwn);
    this.tell();
  }

  covers(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    return this.permissions.covers(threadId, connectorId, instance);
  }

  allowedOnACard(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    return this.permissions.allowedOnACard(threadId, connectorId, instance);
  }

  async during<T>(threadId: string | undefined, connectorId: string, act: () => Promise<T>): Promise<T> {
    this.permissions.dropIfIdle(threadId, connectorId);
    if (!this.acting.has(connectorId)) this.stopped.delete(connectorId);
    this.acting.set(connectorId, (this.acting.get(connectorId) ?? 0) + 1);
    this.tell();
    try {
      return await act();
    } finally {
      const left = (this.acting.get(connectorId) ?? 1) - 1;
      if (left > 0) this.acting.set(connectorId, left);
      else this.acting.delete(connectorId);
      this.permissions.used(threadId, connectorId);
      this.tell();
    }
  }

  askedIn(threadId: string, isNewRequest = false): AskedIn {
    const known = isNewRequest ? undefined : this.places.get(threadId);
    const place = known ?? new AskedIn();
    this.places.set(threadId, place);
    return place;
  }

  get active(): boolean {
    return this.acts || this.permissions.anyFresh;
  }

  mark(): Since {
    return this.interruptions.mark();
  }

  worksAt(rect: WorkPlace): void {
    if (this.acts) this.onPlace?.(rect);
  }

  speechBegan(): void {
    this.interruptions.speechBegan();
  }

  userSpoke(): void {
    this.interruptions.userSpoke();
  }

  end(only?: string): void {
    this.interruptions.stop();
    for (const id of this.acting.keys()) this.stopped.add(id);
    this.onPlace?.(null);
    this.onStop?.();
    const used = new Set([...this.acting.keys(), ...this.permissions.connectorIds].filter((id) => only === undefined || id === only));
    this.permissions.end(only);
    if (used.size > 0) this.onEnd?.([...used]);
    this.tell();
  }

  private get acts(): boolean {
    return [...this.acting.keys()].some((id) => !this.stopped.has(id));
  }

  private tell(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.clock();
    if (this.acting.size === 0) this.permissions.dropIdle(now);
    if (this.permissions.any) {
      this.timer = setTimeout(() => this.tell(), Math.max(1_000, this.permissions.lastUsedAt + WORK_IDLE_MS - now));
      this.timer.unref?.();
    }
    const state: WorkState = this.acts ? "acting" : this.permissions.any ? "on" : "off";
    if (state === this.told) return;
    this.told = state;
    this.onChange?.(state);
  }
}
