import { background } from "@agentic/kernel";
import { ANNOUNCE_BUSY } from "../voice/index.js";
import type { SpeakerPort } from "./service.js";

export const PAUSE_LOOK_MS = 1000;
export const PAUSE_WITHIN_MS = 2 * 60_000;

export interface AtPauseDeps {
  voice: Pick<SpeakerPort, "announce">;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (t: ReturnType<typeof setTimeout>) => void;
}

export class AtPause {
  private readonly stopping = new AbortController();

  constructor(private readonly d: AtPauseDeps) {}

  async say(text: string, allowed: () => Promise<boolean>): Promise<boolean> {
    const until = this.d.now() + PAUSE_WITHIN_MS;
    while (this.d.now() < until && (await allowed()) && !this.stopping.signal.aborted) {
      const heard = Promise.withResolvers<boolean>();
      const r = this.d.voice.announce(text, {
        polite: true,
        requireUnmuted: true,
        langFromText: true,
        onHeard: (at) => (at === undefined ? heard.resolve(false) : background(this.wait(at - this.d.now()).then(() => heard.resolve(true)), "proactivity")),
        onCut: () => heard.resolve(false),
      });
      if (r.spoken) return this.orStopped(heard.promise);
      if (r.reason !== ANNOUNCE_BUSY) return false;
      await this.wait(PAUSE_LOOK_MS);
    }
    return false;
  }

  stop(): void {
    this.stopping.abort();
  }

  private orStopped(heard: Promise<boolean>): Promise<boolean> {
    const stopped = Promise.withResolvers<boolean>();
    this.stopping.signal.addEventListener("abort", () => stopped.resolve(false), { once: true });
    return Promise.race([heard, stopped.promise]);
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        this.d.clearTimer(timer);
        this.stopping.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = this.d.setTimer(done, ms);
      this.stopping.signal.addEventListener("abort", done, { once: true });
    });
  }
}
