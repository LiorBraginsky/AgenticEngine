import type { TraceSink } from "@agentic/kernel";

export const MIN_ANSWER_MS = 120;
export const CLEAR_VOICE_PROB = 0.95;

export const ECHO_MARGIN_MS = 300;

export class Aloud {
  until = 0;

  stopped(at: number): void {
    this.until = Math.min(this.until, at);
  }

  mayEcho(startedAt: number): boolean {
    return startedAt < this.until + ECHO_MARGIN_MS;
  }
}

export interface CardWords {
  waiting(startedAt: number): boolean;
  isAnswer(text: string): boolean;
}

export interface ShortWords {
  ms: number;
  peak: number;
  startedAt: number;
  busy: boolean;
}

export type Accepts = (text: string) => boolean;

export interface ShortWordsEvents {
  onShort(words: ShortWords): Accepts | undefined;
  onNoWords(ms: number, short: boolean): void;
}

export function shortWords(card: CardWords | undefined, trace: TraceSink | undefined, toCard: () => boolean): ShortWordsEvents {
  const whyNot = ({ ms, peak, startedAt, busy }: ShortWords) => {
    if (!card || ms < MIN_ANSWER_MS || !toCard() || !card.waiting(startedAt)) return "short";
    if (busy) return "engine-busy";
    return peak < CLEAR_VOICE_PROB ? "faint" : undefined;
  };
  return {
    onShort(words) {
      const why = whyNot(words);
      if (why === undefined) return (text) => toCard() && card?.waiting(words.startedAt) === true && card.isAnswer(text);
      trace?.record({ kind: "unheard", why, ms: words.ms });
      return undefined;
    },
    onNoWords: (ms, short) => trace?.record({ kind: "unheard", why: short ? "not-an-answer" : "no-words", ms }),
  };
}
