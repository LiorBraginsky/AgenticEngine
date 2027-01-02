import type { CaptionTimers } from "./voice-controller.js";

export const WORK_SHOWS_AFTER_MS = 1_000;

export class WorkSign {
  private turnId: string | undefined;
  private timer: unknown;
  private seen = false;

  constructor(private readonly timers: CaptionTimers, private readonly changed: () => void) {}

  get shown(): boolean {
    return this.seen;
  }

  set(turnId: string, on: boolean): void {
    if (!on && turnId !== this.turnId) return;
    this.clear();
    if (!on) return;
    this.turnId = turnId;
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      this.seen = true;
      this.changed();
    }, WORK_SHOWS_AFTER_MS);
  }

  clear(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = this.turnId = undefined;
    const was = this.seen;
    this.seen = false;
    if (was) this.changed();
  }
}
