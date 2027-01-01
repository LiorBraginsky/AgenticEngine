import type { SpeechJob } from "./speech-job.js";

export interface SpeechCue {
  text: string;
  reached?: () => void;
}

export interface SpeechCues {
  settle(raw: string, clientSessionId: string): string;
  take(sentence: string): SpeechCue;
  over(cut: boolean): void;
  whenLost(stop: () => void): void;
}

export class CueTimeline {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private open = false;

  constructor(
    private readonly cues: SpeechCues | undefined,
    private readonly now: () => number,
    stopTalking: () => void,
  ) {
    cues?.whenLost(() => {
      if (this.open) stopTalking();
    });
  }

  readonly settle = (raw: string, clientSessionId: string): string => this.cues?.settle(raw, clientSessionId) ?? raw;

  readonly plain = (sentence: string): string => this.cues?.take(sentence).text ?? sentence;

  lift(job: SpeechJob, sentences: readonly string[]): string[] {
    const { cues } = this;
    if (!cues) return [...sentences];
    const texts: string[] = [];
    for (const { text, reached } of sentences.map((s) => cues.take(s))) {
      if (reached) {
        const at = job.said.length + texts.length;
        const before = job.cues?.get(at);
        (job.cues ??= new Map()).set(at, before ? () => (before(), reached()) : reached);
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
      }
      texts.push(text);
    }
    return texts;
  }

  starts(job: SpeechJob, sentence: number, at: number): void {
    const reached = job.cues?.get(sentence);
    if (!reached) return;
    this.open = true;
    this.after(at, reached);
  }

  ends(at: number): void {
    if (this.open) this.after(at, () => this.over(false));
  }

  cut(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.open) this.over(true);
  }

  private over(cut: boolean): void {
    this.open = false;
    this.cues?.over(cut);
  }

  private after(at: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, Math.max(0, at - this.now()));
    this.timers.add(timer);
  }
}
