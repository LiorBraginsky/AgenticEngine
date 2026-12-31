export class RecentVoice {
  private frames: { end: number; p: number }[] = [];

  constructor(private readonly samples: number) {}

  push(end: number, p: number): void {
    this.frames.push({ end, p });
    while (this.frames[0]!.end <= end - this.samples) this.frames.shift();
  }

  peakAfter(start: number): number {
    return Math.max(...this.frames.filter((f) => f.end > start).map((f) => f.p));
  }

  quietEnd(from: number, end: number): number {
    let best = end;
    let lowest = Infinity;
    for (const f of this.frames) {
      if (f.end <= from || f.end > end) continue;
      if (f.p <= lowest) {
        lowest = f.p;
        best = f.end;
      }
    }
    return best;
  }
}
