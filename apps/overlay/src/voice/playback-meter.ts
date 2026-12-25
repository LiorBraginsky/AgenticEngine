import type { PlaybackReport } from "@agentic/voice-wire";

export const SAMPLE_MS = 200;
const GAP_MIN_MS = 20;
const STALL_MIN_MS = 40;

export type PlaybackCounters = Omit<PlaybackReport, "type" | "mic">;

export interface MeterClock {
  wall(): number;
  audio(): number;
  repeat(fn: () => void, ms: number): () => void;
}

export class PlaybackMeter {
  private counted: PlaybackCounters | undefined;
  private stopSampling: (() => void) | undefined;
  private lag = 0;
  private sampledAt = 0;
  private silentAt: number | undefined;
  private started = false;

  constructor(private readonly clock: MeterClock) {}

  queued(durationMs: number, silenceBeforeMs: number, sampleRate: number): void {
    const c = this.counted;
    if (c === undefined) return this.begin(durationMs, sampleRate);
    c.played_ms += durationMs;
    if (silenceBeforeMs < GAP_MIN_MS) return;
    c.gaps += 1;
    c.gap_ms += silenceBeforeMs;
  }

  take(stillQueuedMs = 0): PlaybackCounters | undefined {
    if (this.counted === undefined) return undefined;
    this.sample();
    const c = this.counted;
    this.drop();
    if (stillQueuedMs > 0) this.begin(stillQueuedMs, c.sample_rate);
    return {
      played_ms: Math.max(0, Math.round(c.played_ms - stillQueuedMs)),
      gaps: c.gaps,
      gap_ms: Math.round(c.gap_ms),
      stalls: c.stalls,
      stall_ms: Math.round(c.stall_ms),
      page_late_ms: Math.round(c.page_late_ms),
      sample_rate: Math.round(c.sample_rate),
    };
  }

  drop(): void {
    this.stopSampling?.();
    this.stopSampling = undefined;
    this.counted = undefined;
  }

  private begin(queuedMs: number, sampleRate: number): void {
    this.counted = { played_ms: queuedMs, gaps: 0, gap_ms: 0, stalls: 0, stall_ms: 0, page_late_ms: 0, sample_rate: sampleRate };
    const audio = this.clock.audio();
    if (!this.started) this.silentAt ??= audio;
    this.lag = this.clock.wall() - audio;
    this.sampledAt = this.clock.wall();
    this.stopSampling = this.clock.repeat(() => this.sample(), SAMPLE_MS);
  }

  private sample(): void {
    const c = this.counted;
    if (c === undefined) return;
    const wall = this.clock.wall();
    c.page_late_ms = Math.max(c.page_late_ms, wall - this.sampledAt - SAMPLE_MS);
    this.sampledAt = wall;
    const audio = this.clock.audio();
    const lag = wall - audio;
    if (!this.started) {
      this.started = this.silentAt !== undefined && audio > this.silentAt;
      this.lag = lag;
      return;
    }
    const lost = lag - this.lag;
    if (lost > STALL_MIN_MS) {
      c.stalls += 1;
      c.stall_ms += lost;
    }
    if (lost > STALL_MIN_MS || lost < 0) this.lag = lag;
  }
}
