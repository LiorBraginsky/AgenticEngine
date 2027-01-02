import type { VoiceState } from "@agentic/voice-wire";
import type { CaptionTimers } from "./voice-controller.js";

export const WORK_SHOWS_AFTER_MS = 1_000;

const FREE_TO_WORK: ReadonlySet<VoiceState> = new Set(["listening", "thinking", "speaking"]);

export class WorkSign {
  private turnId: string | undefined;
  private timer: unknown;
  private seen = false;
  private silentAfter = false;

  constructor(private readonly timers: CaptionTimers, private readonly changed: () => void, private readonly soundLeftMs: () => number) {}

  over(state: VoiceState): "working" | "thinking" | undefined {
    if (!FREE_TO_WORK.has(state)) return undefined;
    if (this.seen) return "working";
    return this.silentAfter && state === "speaking" ? "thinking" : undefined;
  }

  set(turnId: string, on: boolean): void {
    if (!on && turnId !== this.turnId) return;
    this.clear();
    if (!on) return;
    this.turnId = turnId;
    this.showIn(WORK_SHOWS_AFTER_MS);
  }

  soundCame(): void {
    const was = this.seen || this.silentAfter;
    this.seen = this.silentAfter = false;
    if (was) this.changed();
    if (this.turnId !== undefined) this.showIn(WORK_SHOWS_AFTER_MS);
  }

  stateCame(): void {
    this.silentAfter = false;
  }

  clear(): void {
    this.stopTimer();
    this.turnId = undefined;
    if (!this.seen) return;
    this.seen = false;
    this.silentAfter = true;
    this.changed();
  }

  private showIn(ms: number): void {
    this.stopTimer();
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      const left = this.soundLeftMs();
      if (left > 0) return this.showIn(left + WORK_SHOWS_AFTER_MS);
      this.seen = true;
      this.changed();
    }, ms);
  }

  private stopTimer(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
  }
}
