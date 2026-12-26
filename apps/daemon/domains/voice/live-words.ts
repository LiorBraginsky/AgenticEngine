import { MIC_SAMPLE_RATE, SpokenLang } from "@agentic/voice-wire";
import type { Heard } from "./listening.js";
import { LiveCaption, type CaptionView } from "./live-caption.js";
import { joinText } from "./text.js";
import { TURN } from "./turn-timing.js";

export interface LiveWordsDeps {
  readonly interim: () => boolean;
  listen(from: number, to: number, lang: SpokenLang | undefined): Promise<Heard>;
  quietEnd(from: number, end: number): number;
  prior(): string;
  langOf(text: string): SpokenLang;
  onPartial: ((text: string, draft: number) => void) | undefined;
}

export class LiveWords {
  private readonly caption = new LiveCaption();
  private phrase = 0;
  private open = false;
  private askedAt = 0;
  private asking = false;

  constructor(private readonly deps: LiveWordsDeps) {}

  get from(): number {
    return this.caption.from;
  }

  begin(start: number, from: number): void {
    this.phrase++;
    this.open = true;
    this.askedAt = start;
    this.caption.begin(from);
  }

  over(): void {
    this.phrase++;
    this.open = false;
  }

  goOnFrom(text: string): void {
    this.caption.startWith(text);
  }

  wholePhrase(end: number, stt: Promise<Heard>, before: readonly Promise<string>[]): void {
    if (!this.deps.onPartial) return;
    const phrase = this.phrase;
    const startsWith = this.caption.startsWith;
    Promise.all([stt, ...before]).then(
      ([r, ...head]) => {
        if (this.phrase !== phrase || this.caption.reaches(end)) return;
        const text = joinText(...head, r.text.trim());
        if (text === "") return;
        this.caption.openAt(end);
        this.show(this.caption.replace(text, this.heardLang(r), this.caption.startsWith === startsWith), end);
      },
      () => undefined,
    );
  }

  soFar(end: number): Promise<void> | undefined {
    if (this.asking || !this.deps.onPartial || !this.deps.interim()) return undefined;
    if ((end - Math.max(this.askedAt, this.caption.from)) / MIC_SAMPLE_RATE < TURN.INTERIM_S) return undefined;
    this.askedAt = end;
    this.asking = true;
    const phrase = this.phrase;
    const { window, from } = this.caption;
    const close = (end - from) / MIC_SAMPLE_RATE >= TURN.CAPTION_WINDOW_S;
    const to = close ? this.deps.quietEnd(from, end) : end;
    return this.deps.listen(from, to, this.caption.lang).then(
      (r) => {
        this.asking = false;
        if (!this.open || this.phrase !== phrase || this.caption.window !== window) return;
        const text = r.text.trim();
        if (close) {
          this.caption.openAt(to);
          this.show(this.caption.close(text, this.heardLang(r)), to);
        } else this.show(this.caption.hear(text, this.heardLang(r), this.deps.prior()), to);
      },
      () => {
        this.asking = false;
      },
    );
  }

  private show(view: CaptionView, to: number): void {
    if (this.caption.show(view, to)) this.deps.onPartial?.(view.text, view.draft);
  }

  private heardLang(heard: Heard): SpokenLang {
    const named = SpokenLang.safeParse(heard.lang);
    return named.success ? named.data : this.deps.langOf(heard.text);
  }
}
