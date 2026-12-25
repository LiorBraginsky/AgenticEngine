import { SpokenLang } from "@agentic/voice-wire";
import { joinText } from "./text.js";

export interface CaptionView {
  text: string;
  draft: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export class LiveCaption {
  private head = "";
  private done = "";
  private sure: string[] = [];
  private guess: string[] = [];
  private held: SpokenLang | undefined;

  get lang(): SpokenLang | undefined {
    return this.held;
  }

  reset(): void {
    this.head = "";
    this.held = undefined;
    this.settle("");
  }

  startWith(text: string): void {
    this.head = text;
  }

  hear(text: string, lang: SpokenLang, expected: string): CaptionView {
    const words = splitWords(text);
    let same = 0;
    while (same < words.length && same < this.guess.length && key(words[same]!) === key(this.guess[same]!)) same++;
    if (same > this.sure.length) {
      this.sure.push(...words.slice(this.sure.length, same));
      this.held ??= lang;
    }
    this.guess = words;
    const known = this.held ?? expected;
    const draft = known === "" || known === lang ? words.slice(this.sure.length, -1).join("").trimEnd() : "";
    return this.view(draft);
  }

  close(text: string, lang: SpokenLang): CaptionView {
    this.held ??= lang;
    this.settle(joinText(this.done, [...this.sure, ...splitWords(text).slice(this.sure.length)].join("").trim()));
    return this.view("");
  }

  replace(text: string, lang: SpokenLang): CaptionView {
    this.held ??= lang;
    this.head = "";
    this.settle(text);
    return this.view("");
  }

  private settle(text: string): void {
    this.done = text;
    this.sure = [];
    this.guess = [];
  }

  private view(draft: string): CaptionView {
    return { text: joinText(this.head, this.done, this.sure.join("").trim(), draft), draft: draft.length };
  }
}

export function splitWords(text: string): string[] {
  const words: string[] = [];
  let lead = "";
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike) {
      words.push(lead + segment);
      lead = "";
    } else if (words.length === 0) lead += segment;
    else words[words.length - 1] += segment;
  }
  return words;
}

function key(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}
