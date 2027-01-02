import type { CaptionTimers } from "./voice-controller.js";

export const WORK_SHOWS_AFTER_MS = 1_000;
const ASK_AGAIN_MS = 50;

export class WorkSign {
  private turnId: string | undefined;
  private timer: unknown;
  private seen = false;

  constructor(private readonly timers: CaptionTimers, private readonly changed: () => void, private readonly soundLeftMs: () => number) {}

  get shown(): boolean {
    return this.seen;
  }

  set(turnId: string, on: boolean): void {
    if (!on && turnId !== this.turnId) return;
    this.clear();
    if (!on) return;
    this.turnId = turnId;
    this.showIn(WORK_SHOWS_AFTER_MS);
  }

  soundCame(): void {
    if (!this.seen) return;
    this.seen = false;
    this.changed();
    this.showIn(ASK_AGAIN_MS);
  }

  private showIn(ms: number): void {
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      const left = this.soundLeftMs();
      if (left > 0) return this.showIn(Math.max(ASK_AGAIN_MS, left));
      this.seen = true;
      this.changed();
    }, ms);
  }

  clear(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = this.turnId = undefined;
    const was = this.seen;
    this.seen = false;
    if (was) this.changed();
  }
}
