import { DEFAULT_SILENCE_MINUTES, type SilenceMinutes } from "@agentic/contracts";

export const WAITING_END_MS = 10 * 60_000;
const RECHECK_MS = 1_000;
const SETTING_RECHECK_MS = 15_000;

export const silenceMs = (minutes: SilenceMinutes = DEFAULT_SILENCE_MINUTES): number => (minutes === "never" ? Infinity : minutes * 60_000);

export type TalkActivity = "talking" | "waiting" | "quiet" | "unknown-voice";

export interface SilenceTimerDeps {
  now: () => number;
  activity: () => TalkActivity;
  quietMs: () => number;
  onSilence: () => void;
}

export class SilenceTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastTalk = 0;

  constructor(private readonly deps: SilenceTimerDeps) {}

  restart(at = 0): void {
    this.lastTalk = Math.max(at, this.deps.now());
    this.check();
  }

  talked(at = 0): void {
    if (this.timer) this.restart(at);
  }

  look(): void {
    if (this.timer) this.check();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private check(): void {
    this.stop();
    const activity = this.deps.activity();
    if (activity === "talking") this.lastTalk = Math.max(this.lastTalk, this.deps.now());
    const quiet = this.deps.now() - this.lastTalk;
    const quietMs = this.deps.quietMs();
    const limit = activity === "waiting" ? Math.max(WAITING_END_MS, quietMs) : quietMs;
    const mayEnd = activity === "waiting" || activity === "quiet";
    if (mayEnd && quiet >= limit) return this.deps.onSilence();
    this.timer = setTimeout(() => this.check(), mayEnd && quiet < quietMs ? Math.min(quietMs - quiet, SETTING_RECHECK_MS) : RECHECK_MS);
  }
}
