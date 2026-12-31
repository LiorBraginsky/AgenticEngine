import type { CaptionEvent, SkippedLine } from "./captions.js";
import type { CaptionTimers } from "./voice-controller.js";

export const SKIPPED_SHOWN_MS = 6_000;

export class SkippedPhrase {
  private shown: SkippedLine | undefined;
  private answered: string | undefined;
  private timer: unknown;

  constructor(
    private readonly timers: CaptionTimers,
    private readonly caption: (ev: CaptionEvent) => void,
    private readonly send: (turnId: string) => void,
  ) {}

  show(turnId: string, text: string): void {
    this.forget();
    this.shown = { turnId, text };
    this.timer = this.timers.set(() => this.clear(), SKIPPED_SHOWN_MS);
    this.caption({ type: "skipped", turnId, text });
  }

  clear(): void {
    if (this.shown === undefined) return;
    this.forget();
    this.caption({ type: "skip_over" });
  }

  answer(turnId: string): void {
    const phrase = this.shown;
    if (phrase?.turnId !== turnId) return;
    this.forget();
    this.answered = turnId;
    this.send(turnId);
    this.caption({ type: "user", text: phrase.text });
  }

  wasAnswered(turnId: string): boolean {
    return this.answered === turnId;
  }

  private forget(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.shown = undefined;
  }
}
