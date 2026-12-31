import type { TraceEntry } from "@agentic/kernel";
import type { PlaybackReport } from "@agentic/voice-wire";

export const playedInWindow = (r: PlaybackReport): TraceEntry => ({
  kind: "played", ms: r.played_ms, gaps: r.gaps, gapMs: r.gap_ms, stalls: r.stalls, stallMs: r.stall_ms,
  pageLateMs: r.page_late_ms, sampleRate: r.sample_rate, mic: r.mic,
});

export class Played {
  private last: { until: number; onCut: () => void } | undefined;

  constructor(private readonly now: () => number) {}

  follow(o: { onHeard?: (heardAt: number | undefined) => void; onCut?: () => void }): (heardAt: number | undefined) => void {
    return (heardAt) => {
      if (heardAt !== undefined && o.onCut !== undefined) this.last = { until: heardAt, onCut: o.onCut };
      o.onHeard?.(heardAt);
    };
  }

  cut(): void {
    const last = this.last;
    this.last = undefined;
    if (last !== undefined && this.now() < last.until) last.onCut();
  }
}
