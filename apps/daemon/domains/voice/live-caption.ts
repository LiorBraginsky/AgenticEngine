import type { SpokenLang } from "@agentic/voice-wire";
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
  private unsure: string[] = [];
  private held: SpokenLang | undefined;

  get lang(): SpokenLang | undefined {
    return this.held;
  }

  get startsWith(): string {
    return this.head;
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
    const rest = this.afterSure(splitWords(text));
    let same = 0;
    while (same < rest.length && same < this.unsure.length && key(rest[same]!) === key(this.unsure[same]!)) same++;
    if (same > 0) this.held ??= lang;
    this.sure.push(...rest.slice(0, same));
    this.unsure = rest.slice(same);
    const known = this.held ?? expected;
    return this.view(known === "" || known === lang ? this.unsure.slice(0, -1).join("").trim() : "");
  }

  close(text: string, lang: SpokenLang): CaptionView {
    const words = splitWords(text);
    if (words.length > 0) this.held ??= lang;
    const rest = this.afterSure(words);
    this.settle(joinText(this.done, [...this.sure, ...rest].join("").trim()));
    return this.view("");
  }

  replace(text: string, lang: SpokenLang, includesStart: boolean): CaptionView {
    this.held = lang;
    if (includesStart) this.head = "";
    this.settle(text);
    return this.view("");
  }

  private afterSure(words: string[]): string[] {
    const count = this.sure.length;
    if (count === 0) return words;
    const last = this.sure[count - 1]!;
    let at = -1;
    words.forEach((word, i) => {
      if (key(word) === key(last) && (at < 0 || Math.abs(i - count + 1) < Math.abs(at - count + 1))) at = i;
    });
    const gap = at < 0 ? " " : words[at]!.slice(words[at]!.trimEnd().length);
    this.sure[count - 1] = last.trimEnd() + gap;
    return words.slice(at < 0 ? count : at + 1);
  }

  private settle(text: string): void {
    this.done = text;
    this.sure = [];
    this.unsure = [];
  }

  private view(draft: string): CaptionView {
    return { text: joinText(this.head, this.done, (this.sure.join("") + draft).trim()), draft: draft.length };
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
