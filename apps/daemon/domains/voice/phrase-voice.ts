import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import type { VoicePrint } from "./known-voice.js";

const TELLS_SAMPLES = MIC_SAMPLE_RATE;
export const WINDOW_SAMPLES = 1.5 * MIC_SAMPLE_RATE;
const STEP_SAMPLES = WINDOW_SAMPLES / 2;

export interface PhraseVoice {
  readonly prints: readonly VoicePrint[] | undefined;
  readonly heard: Promise<readonly VoicePrint[]>;
}

type Voices = (pcm: Int16Array) => Promise<readonly VoicePrint[]>;
type Sound = (from: number, end: number) => Int16Array;

const known = (heard: Promise<readonly VoicePrint[]>): PhraseVoice => {
  const voice: { prints: readonly VoicePrint[] | undefined; heard: Promise<readonly VoicePrint[]> } = { prints: undefined, heard };
  heard.then((prints) => (voice.prints = prints), () => undefined);
  return voice;
};

const wholeOrNothing = (windows: readonly (readonly VoicePrint[])[]): readonly VoicePrint[] =>
  windows.some((prints) => prints.length === 0) ? [] : windows.flat();

export class SpeechPrints {
  private from = 0;
  private next = 0;
  private windows: Promise<readonly VoicePrint[]>[] = [];

  constructor(
    private readonly sound: Sound,
    private readonly voices: Voices | undefined,
  ) {}

  begin(from: number): void {
    this.from = this.next = from;
    this.windows = [];
  }

  soFar(end: number): void {
    for (; this.next + WINDOW_SAMPLES <= end; this.next += STEP_SAMPLES) this.windows.push(this.print(this.next, this.next + WINDOW_SAMPLES));
  }

  upTo(end: number): PhraseVoice {
    this.soFar(end);
    if (!this.voices || end - this.from < TELLS_SAMPLES) return { prints: [], heard: Promise.resolve([]) };
    const reached = this.windows.length > 0 && this.next - STEP_SAMPLES + WINDOW_SAMPLES === end;
    const windows = reached ? [...this.windows] : [...this.windows, this.last(end)];
    return known(Promise.all(windows).then(wholeOrNothing));
  }

  last(end: number): Promise<readonly VoicePrint[]> {
    return this.print(Math.max(this.from, end - WINDOW_SAMPLES), end);
  }

  private print(from: number, end: number): Promise<readonly VoicePrint[]> {
    return this.voices?.(this.sound(from, end)).catch(() => []) ?? Promise.resolve([]);
  }
}

export function voiceOfPhrase(pieces: readonly PhraseVoice[]): PhraseVoice {
  return {
    get prints() {
      const all = pieces.map((p) => p.prints);
      return all.every((p) => p !== undefined) ? all.flat() : undefined;
    },
    heard: Promise.all(pieces.map((p) => p.heard)).then((all) => all.flat()),
  };
}
