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
  private shown = "";
  private shownTo = 0;
  private openFrom = 0;
  private openWindow = 0;

  get from(): number {
    return this.openFrom;
  }

  get window(): number {
    return this.openWindow;
  }

  get lang(): SpokenLang | undefined {
    return this.held;
  }

  get startsWith(): string {
    return this.head;
  }

  begin(from: number): void {
    this.openAt(from);
    this.shown = "";
    this.head = "";
    this.held = undefined;
    this.settle("");
  }

  openAt(from: number): void {
    this.openFrom = from;
    this.openWindow++;
  }

  reaches(end: number): boolean {
    return this.openFrom > end || this.shownTo > end;
  }

  show(view: CaptionView, to: number): boolean {
    if (view.text === "") return false;
    if (!this.shown.startsWith(view.text)) this.shownTo = to;
    this.shown = view.text;
    return true;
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
    const cut = prefixLikest(this.sure.map(key), words.map(key));
    const before = cut === 0 ? last : words[cut - 1]!;
    this.sure[count - 1] = last.trimEnd() + before.slice(before.trimEnd().length);
    return words.slice(cut);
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

const COST = { addedBefore: 2, added: 3, changed: 5 } as const;

function prefixLikest(sure: readonly string[], words: readonly string[]): number {
  let edits = [0, ...words.map((_, j) => (j + 1) * COST.addedBefore)];
  sure.forEach((word, i) => {
    const next = [(i + 1) * COST.changed];
    words.forEach((other, j) => next.push(Math.min(edits[j]! + (word === other ? 0 : COST.changed), edits[j + 1]! + COST.changed, next[j]! + COST.added)));
    edits = next;
  });
  const cost = (cut: number) => [edits[cut]!, words[cut - 1] === sure.at(-1) ? 0 : 1, Math.abs(cut - sure.length)] as const;
  let best = 0;
  for (let cut = 1; cut <= words.length; cut++) {
    const [a, b] = [cost(cut), cost(best)];
    const differs = a.findIndex((n, i) => n !== b[i]);
    if (differs >= 0 && a[differs]! < b[differs]!) best = cut;
  }
  return best;
}

function key(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}
