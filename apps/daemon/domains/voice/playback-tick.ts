import type { TurnTaker } from "./turn-taker.js";

export class PlaybackTick {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly now: () => number) {}

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  schedule(taker: TurnTaker | undefined): void {
    this.stop();
    if (!taker) return;
    const wait = taker.playbackEndsAt - this.now();
    if (wait <= 0) {
      taker.tick();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      taker.tick();
    }, wait + 1);
  }
}
