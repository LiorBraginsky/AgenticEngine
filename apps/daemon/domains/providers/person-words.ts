const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const ATTACHED_BEFORE = /[^\s\p{L}\p{M}\p{N}]*$/u;
const ATTACHED_AFTER = /^[^\s\p{L}\p{M}\p{N}]*/u;
const TRAILING_EMOJI = /^[ \t]*(?:\p{Extended_Pictographic}|\p{RI}|\p{Emoji_Modifier}|[\u200d\ufe0f])+/u;
const PAIRS: readonly (readonly [string, string])[] = [["(", ")"], ["[", "]"], ["{", "}"], ["«", "»"], ["“", "”"], ["„", "“"], ["‘", "’"], ['"', '"'], ["'", "'"]];
const LETTER_APOSTROPHES = /[\u02BB\u02BC]/gu;
const JOINERS = ",;:";

const UNITS = new Intl.Segmenter(undefined, { granularity: "word" });

interface Word {
  key: string;
  start: number;
  end: number;
}

const letters = (text: string): string => (text.match(WORD) ?? []).join("").replace(LETTER_APOSTROPHES, "").normalize("NFKC").toUpperCase();

function words(text: string): Word[] {
  return [...text.matchAll(WORD)].flatMap((run) =>
    [...UNITS.segment(run[0])].map((u) => ({ key: letters(u.segment), start: run.index + u.index, end: run.index + u.index + u.segment.length }))).filter((w) => w.key !== "");
}

function find(said: readonly Word[], target: string): [from: number, to: number] | undefined {
  for (let from = 0; from < said.length; from++) {
    let rest = target;
    for (let to = from; to < said.length && rest.startsWith(said[to]!.key); to++) {
      rest = rest.slice(said[to]!.key.length);
      if (rest === "") return [from, to];
    }
  }
  return undefined;
}

export function saidWords(message: string, quote: string): boolean {
  return letters(quote) !== "" && find(words(message), letters(quote)) !== undefined;
}

export function sameWords(a: string, b: string): boolean {
  return letters(a) === letters(b);
}

export function sharedWords(text: string, other: string): { shared: number; total: number } {
  const theirs = new Set(words(other).map((w) => w.key));
  const own = words(text);
  return { shared: own.filter((w) => theirs.has(w.key)).length, total: own.length };
}

export function personWords(message: string, quote: string): string | undefined {
  const said = words(message);
  const at = letters(quote) === "" ? undefined : find(said, letters(quote));
  if (at === undefined || at[0] === at[1]) return undefined;
  const [first, last] = [said[at[0]]!, said[at[1]]!];
  const before = message.slice(said[at[0] - 1]?.end ?? 0, first.start);
  const after = message.slice(last.end, said[at[1] + 1]?.start ?? message.length);
  const quoteBefore = quote.slice(0, quote.search(WORD_CHAR));
  const quoteAfter = /[^\p{L}\p{M}\p{N}]*$/u.exec(quote)?.[0] ?? "";
  const kept = symbolsBefore(before, quoteBefore) + message.slice(first.start, last.end) + symbolsAfter(after, quoteAfter);
  return unwrapped(kept, quote);
}

function symbolsAfter(gap: string, quoted: string): string {
  const attached = ATTACHED_AFTER.exec(gap)?.[0].length ?? 0;
  const tail = quoted.trim();
  const asQuoted = tail === "" || !gap.trimStart().startsWith(tail) ? 0 : gap.indexOf(tail) + tail.length;
  const emoji = TRAILING_EMOJI.exec(gap)?.[0].length ?? 0;
  return gap.slice(0, Math.max(attached, asQuoted, emoji)).trimEnd();
}

function symbolsBefore(gap: string, quoted: string): string {
  const attached = ATTACHED_BEFORE.exec(gap)?.[0] ?? "";
  const lead = quoted.trim();
  if (lead !== "" && gap.trimEnd().endsWith(lead)) return gap.slice(gap.lastIndexOf(lead));
  return attached.length === gap.length && !/^\s*$/u.test(gap) && quoted === "" ? attached.replace(/^[,;:.!?…]+/u, "") : attached;
}

function unwrapped(text: string, quote: string): string {
  let out = text.trim();
  for (;;) {
    const trimmed = trimOnce(out, quote.trim());
    if (trimmed === out) return out;
    out = trimmed;
  }
}

function trimOnce(text: string, quote: string): string {
  const first = text[0] ?? "";
  const last = text.at(-1) ?? "";
  if (JOINERS.includes(last) && !quote.endsWith(last)) return text.slice(0, -1).trimEnd();
  if (JOINERS.includes(first) && !quote.startsWith(first)) return text.slice(1).trimStart();
  const inner = text.slice(1, -1);
  if (PAIRS.some(([a, b]) => a === first && b === last && !inner.includes(a) && !inner.includes(b)) && !quote.startsWith(first) && !quote.endsWith(last)) return inner.trim();
  if (!quote.endsWith(last) && PAIRS.some(([a, b]) => b === last && !text.slice(0, -1).includes(a)) && !PAIRS.some(([a, b]) => b === last && text.slice(0, -1).includes(a))) return text.slice(0, -1).trimEnd();
  if (!quote.startsWith(first) && PAIRS.some(([a]) => a === first) && !PAIRS.some(([a, b]) => a === first && text.slice(1).includes(b))) return text.slice(1).trimStart();
  return text;
}
