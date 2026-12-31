import { SpokenLang } from "@agentic/voice-wire";
import { withoutMemoryMarks } from "../providers/index.js";

const LANGS = SpokenLang.options;

const ALPHABET: Record<SpokenLang, RegExp> = {
  uk: /[абвгґдеєжзиіїйклмнопрстуфхцчшщьюяʼ]/u,
  en: /[a-z]/u,
  ru: /[абвгдеёжзийклмнопрстуфхцчшщъыьэюя]/u,
  ar: /[\p{Script=Arabic}]/u,
  bg: /[абвгдежзийклмнопрстуфхцчшщъьюя]/u,
  bn: /[\p{Script=Bengali}]/u,
  ca: /[a-zàçèéíïòóúü]/u,
  cs: /[a-záčďéěíňóřšťúůýž]/u,
  da: /[a-zæøåé]/u,
  de: /[a-zäöüß]/u,
  el: /[\p{Script=Greek}]/u,
  es: /[a-záéíñóúü]/u,
  fi: /[a-zäåö]/u,
  fr: /[a-zàâæçèéêëîïôœùûüÿ]/u,
  he: /[\p{Script=Hebrew}]/u,
  hi: /[\p{Script=Devanagari}]/u,
  hr: /[a-zčćđšž]/u,
  hu: /[a-záéíóöőúüű]/u,
  id: /[a-z]/u,
  it: /[a-zàèéìîòóù]/u,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]/u,
  kk: /[аәбвгғдеёжзийкқлмнңоөпрстуұүфхһцчшщъыіьэюя]/u,
  kn: /[\p{Script=Kannada}]/u,
  ko: /[\p{Script=Hangul}]/u,
  lt: /[a-ząčęėįšųūž]/u,
  ms: /[a-z]/u,
  nl: /[a-zéëïóöüèáíú]/u,
  no: /[a-zæøåéòóô]/u,
  pl: /[a-ząćęłńóśźż]/u,
  pt: /[a-záâãàçéêíóôõúü]/u,
  ro: /[a-zăâîșțşţ]/u,
  sk: /[a-záäčďéíĺľňóôŕšťúýž]/u,
  sl: /[a-zčšž]/u,
  sv: /[a-zåäöé]/u,
  ta: /[\p{Script=Tamil}]/u,
  te: /[\p{Script=Telugu}]/u,
  th: /[\p{Script=Thai}]/u,
  tr: /[a-zçğıöşü]/u,
  vi: /[a-zàáâãèéêìíòóôõùúýăđĩũơưạ-ỹ]/u,
  zh: /[\p{Script=Han}]/u,
};

export const wordsOf = (text: string): string[] => text.split(/\s+/u).filter((w) => letters(w).length > 0);
const WHOLE_PHRASE_WORDS = 3;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const segmenter = new Intl.Segmenter("en", { granularity: "word" });
const unspacedWords = (text: string): number => [...segmenter.segment(text)].filter((s) => s.isWordLike === true).length;
export const isWholePhrase = (text: string): boolean => (UNSPACED.test(text) ? unspacedWords(text) : wordsOf(text).length) >= WHOLE_PHRASE_WORDS;
const letters = (text: string): string[] => text.normalize("NFC").toLowerCase().match(/\p{L}/gu) ?? [];

export const hasLetters = (text: string): boolean => letters(text).length > 0;

export function readableBy(text: string, lang: SpokenLang): boolean {
  return letters(text).some((c) => ALPHABET[lang].test(c));
}

export function ownScriptText(sentence: string): string {
  const rest = sentence.replace(/\p{Script=Latin}/gu, "");
  return /\p{L}/u.test(rest) ? rest : sentence;
}

type Scores = (text: string, opts: { only: string[] }) => { lang: string; accuracy: number }[];
let scoresOf: Scores | undefined;
let scored: ReadonlySet<string> = new Set();

export async function loadLangStats(): Promise<void> {
  try {
    if (scoresOf) return;
    const stats = await import("tinyld");
    scored = new Set(stats.supportedLanguages.map((l) => stats.toISO2(l)));
    scoresOf = stats.detectAll;
  } catch (err) {
    console.warn(`[voice] language statistics did not load, going by alphabets alone: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const CLEAR_LEAD = 0.5;
const MAX_BORROWED = 1 / 3;
const LONG_ENOUGH_WORDS = 12;
const NEARLY_AS_LIKELY = 0.8;
const MAX_NAME_WORDS = 3;

export function identifyLang(text: string, prefer: readonly (SpokenLang | undefined)[] = []): SpokenLang {
  const part = ownScriptText(text);
  const own = letters(part);
  const kept = prefer.filter((l): l is SpokenLang => l !== undefined);
  const whole = LANGS.filter((l) => own.length > 0 && own.every((c) => ALPHABET[l].test(c)));
  const base = whole.length > 0 ? whole : LANGS.filter((l) => own.some((c) => ALPHABET[l].test(c)));
  const pool = LANGS.filter((l) => base.includes(l) || (own.length > 0 && kept.includes(l) && borrows(own, l)));
  const fits = kept.filter((l) => pool.includes(l));
  const ranked = rank(part, pool);
  const scoreOf = (l: SpokenLang): number => ranked.find((r) => r.l === l)?.score ?? 0;
  const plain = fits.find((l) => base.includes(l));
  const first = fits[0];
  const settled = (plain !== undefined && first !== undefined && scoreOf(plain) >= scoreOf(first) ? plain : first) ?? base[0] ?? kept[0] ?? "en";
  const winner = clearWinner(ranked);
  if (winner === undefined || fits.includes(winner)) return winner ?? settled;
  if (restsOnOneWord(part, pool, winner, settled)) return settled;
  return fits.find((l) => !scored.has(l) && base.includes(l)) ?? winner;
}

export function openingLang(opening: string, next: readonly string[], known: readonly SpokenLang[]): SpokenLang | undefined {
  const possible = possibleLangs(opening, known);
  if (possible.length < 2) return identifyLang(opening, known);
  return next.map((text) => toldLang(text, known)).find((l) => l !== undefined && possible.includes(l));
}

export function awaitsLang(opening: string, next: string, known: readonly SpokenLang[]): boolean {
  const possible = possibleLangs(opening, known);
  if (possible.length < 2) return false;
  const told = toldLang(next, known);
  if (told === undefined) return true;
  return !possible.includes(told) && wordsOf(next).length <= MAX_NAME_WORDS;
}

function toldLang(text: string, known: readonly SpokenLang[]): SpokenLang | undefined {
  const possible = letters(text).length > 0 ? possibleLangs(text, known) : [];
  return possible.length === 1 ? possible[0] : undefined;
}

function possibleLangs(text: string, known: readonly SpokenLang[]): SpokenLang[] {
  const langs = [...new Set(known)];
  return [...new Set(langs.map((l) => identifyLang(text, [l, ...langs])))];
}

interface Ranked {
  l: SpokenLang;
  score: number;
}

function rank(text: string, pool: readonly SpokenLang[]): Ranked[] {
  const scores = new Map(pool.length > 1 ? scoresOf?.(text, { only: [...pool] }).map((s) => [s.lang, s.accuracy]) : []);
  return pool.map((l) => ({ l, score: scores.get(l) ?? 0 })).sort((a, b) => b.score - a.score);
}

function clearWinner([best, next]: readonly Ranked[]): SpokenLang | undefined {
  return best && next && best.score - next.score >= CLEAR_LEAD ? best.l : undefined;
}

function borrows(own: readonly string[], lang: SpokenLang): boolean {
  const foreign = own.filter((c) => !ALPHABET[lang].test(c));
  return foreign.length <= own.length * MAX_BORROWED && ALPHABET[lang].test("a") && own.every((c) => /\p{Script=Latin}/u.test(c));
}

function restsOnOneWord(text: string, pool: readonly SpokenLang[], winner: SpokenLang, rival: SpokenLang): boolean {
  const words = wordsOf(text);
  if (words.length > LONG_ENOUGH_WORDS) return false;
  return words.some((_, i) => {
    const left = rank(words.filter((_w, j) => j !== i).join(" "), pool);
    const scoreOf = (l: SpokenLang): number => left.find((r) => r.l === l)?.score ?? 0;
    return scoreOf(winner) < scoreOf(rival) * NEARLY_AS_LIKELY;
  });
}

export const MAX_SPOKEN_SENTENCES = 3;
export const MAX_SPOKEN_PIECE_CHARS = 400;

export function speakableText(raw: string): string {
  let t = withoutMemoryMarks(raw);
  t = t.replace(/```[\s\S]*?(```|$)/g, " ");
  t = t.replace(/`([^`\n]*)`/g, "$1");
  t = t.replace(/!\[([^\][]*)\]\([^()\s]*(?:\s+"(?:[^"\n.!?…]|[.!?…](?!\s))*")?\)/g, "$1");
  t = t.replace(/\[([^\][]*)\]\([^()\s]*(?:\s+"(?:[^"\n.!?…]|[.!?…](?!\s))*")?\)/g, "$1");
  t = t.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
  t = t.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s(?:[^<>\n.!?…]|[.!?…](?!\s))*)?\/?>/g, " ");
  t = t.replace(/^\s{0,3}(?:#{1,6}|>+|[-*+•]|\d+[.)])\s+/gm, "");
  t = t.replace(/^\s*(?:[-*_]\s*){3,}$/gm, " ");
  t = t.replace(/\|/g, " ");
  t = t.replace(/[*_~#`[\]]+/g, "");
  t = t.replace(/\s+/g, " ");
  return t.trim();
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…؟।])\s+|(?<=[。！？])\s*/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function speakableSentences(raw: string): string[] {
  return splitSentences(speakableText(raw)).flatMap(speechPieces);
}

const spokenKey = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export function notYetSaid(said: readonly string[], sentences: readonly string[]): string[] {
  const left = said.map((text) => ({ text, key: spokenKey(text) }));
  const out: string[] = [];
  let rest = [...sentences];
  while (rest.length > 0) {
    const key = spokenKey(rest[0]!);
    const whole = left.findIndex((o) => o.key === key);
    const opening = whole >= 0 ? -1 : left.findIndex((o) => endsMidSentence(o.text) && afterSpoken(rest, o.key) !== undefined);
    if (opening < 0) {
      if (whole >= 0) left.splice(whole, 1);
      else out.push(rest[0]!);
      rest = rest.slice(1);
      continue;
    }
    for (let next = afterSpoken(rest, left[opening]?.key); next; next = afterSpoken(rest, left[opening]?.key)) {
      rest = next;
      left.splice(opening, 1);
    }
  }
  return out;
}

export function notYetSpoken(said: readonly string[], reply: string): { unsaid: string[]; tail: string | undefined } {
  const all = speakableSentences(reply);
  const unsaid = notYetSaid(said, all);
  return { unsaid, tail: unsaid.find((s) => !all.includes(s)) };
}

export const WRITTEN_WITHOUT_SPACES = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;

function afterSpoken(sentences: readonly string[], key: string | undefined): string[] | undefined {
  if (!key || !spokenKey(sentences.join(" ")).startsWith(key)) return undefined;
  let missing = key.length;
  for (const [i, sentence] of sentences.entries()) {
    let at = 0;
    for (const char of sentence) {
      if (missing === 0) break;
      missing -= spokenKey(char).length;
      at += char.length;
    }
    if (missing > 0) continue;
    const rest = sentence.slice(at);
    if (/^[\p{L}\p{N}]/u.test(rest) && (key.length < MIN_OPENING_CHARS || !WRITTEN_WITHOUT_SPACES.test(rest))) return undefined;
    const unsaid = rest.replace(/^[\p{M}\p{Pe}\p{Pf}\p{Po}]*\s*(?:[—–]\s+)?/u, "");
    return [...(spokenKey(unsaid) === "" ? [] : [unsaid]), ...sentences.slice(i + 1)];
  }
  return [];
}

const MIN_OPENING_CHARS = 24;
const CLAUSE_END = /[,;:—](?=\s)|[،؛，、；：](?=[^\p{N}])/gu;
const PLAIN_START = /^\s*[^\n<>{[\]`~|⟦]*/u;

export const endsMidSentence = (piece: string): boolean => /[,;:—،؛，、；：]$/u.test(piece);

function unalterableOpening(raw: string): string | undefined {
  const plain = PLAIN_START.exec(raw)?.[0].length ?? 0;
  const [sentence = ""] = splitSentences(speakableText(raw));
  for (const { index } of raw.matchAll(CLAUSE_END)) {
    if (index >= plain) return undefined;
    const opening = speakableText(raw.slice(0, index + 1));
    if (opening.length >= MIN_OPENING_CHARS && endsMidSentence(opening)) return sentence.startsWith(opening) ? opening : undefined;
  }
  return undefined;
}

function speechPieces(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > MAX_SPOKEN_PIECE_CHARS) {
    const sp = rest.lastIndexOf(" ", MAX_SPOKEN_PIECE_CHARS);
    const at = sp > MAX_SPOKEN_PIECE_CHARS / 2 ? sp : MAX_SPOKEN_PIECE_CHARS;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

export class SentenceStream {
  private round = "";
  private emittedInRound = 0;
  private opened = false;
  private opening = "";
  tail: string | undefined;

  constructor(
    private readonly unclear: (opening: string, next: string) => boolean = () => false,
    private readonly startsEarly: (opening: string) => boolean = () => true,
    private readonly settle: (raw: string) => string = (raw) => raw,
  ) {}

  get ahead(): string {
    const wholeWords = this.round.replace(/\S+$/u, "");
    return splitSentences(speakableText(this.settle(wholeWords)))[this.emittedInRound + (this.opened ? 0 : 1)] ?? "";
  }

  push(delta: string): string[] {
    this.round += delta;
    const sents = splitSentences(speakableText(this.settle(this.round)));
    const finished = sents.length - 1;
    if (finished === 0 && this.emittedInRound === 0 && this.opening === "") {
      const opening = unalterableOpening(this.round);
      if (opening === undefined || !this.startsEarly(opening)) return [];
      this.opened = true;
      return [(this.opening = opening)];
    }
    if (!this.opened && finished === 1 && this.unclear(sents[0]!, this.ahead)) return [];
    return this.take(sents, finished);
  }

  endRound(): string[] {
    const sents = splitSentences(speakableText(this.settle(this.round)));
    const out = this.take(sents, sents.length);
    this.round = "";
    this.emittedInRound = 0;
    return out;
  }

  dropRound(): void {
    this.round = "";
    this.emittedInRound = 0;
    this.opening = "";
  }

  private take(sents: string[], finished: number): string[] {
    const out: string[] = [];
    this.opened ||= finished > 0;
    while (this.emittedInRound < finished) {
      const sentence = sents[this.emittedInRound++]!;
      const pieces = speechPieces(this.opening !== "" && sentence.startsWith(this.opening) ? sentence.slice(this.opening.length).trim() : sentence);
      if (this.opening !== "") this.tail = pieces[0];
      this.opening = "";
      out.push(...pieces);
    }
    return out;
  }
}

export function memoryWriteRound(tools: readonly string[]): boolean {
  return tools.length > 0 && tools.every((t) => t === "memory_remember" || t === "memory_forget");
}

export const MAX_CAPTION_CHARS = 2_000;

export function captionText(text: string): string {
  return text.length <= MAX_CAPTION_CHARS ? text : `…${text.slice(text.length - MAX_CAPTION_CHARS + 1)}`;
}

export function activityLabel(tools: readonly string[]): string {
  const first = tools[0] ?? "";
  if (first === "memory_search") return "Searching memory…";
  if (first === "memory_remember") return "Remembering…";
  if (first === "memory_forget") return "Forgetting…";
  if (first === "claude_code") return "Handing it to Claude Code…";
  if (first === "claude_code_status") return "Checking on Claude Code…";
  if (first === "end_conversation") return "Wrapping up…";
  if (first === "screen_look") return "Looking at the screen…";
  if (first === "add_language") return "Asking to add a language…";
  const sep = first.indexOf("__");
  if (sep > 0) {
    const app = first.slice(0, sep).replace(/[_-]+/g, " ").trim().slice(0, 40);
    return `Using ${app.charAt(0).toUpperCase()}${app.slice(1)}…`;
  }
  return "Working…";
}

export function joinText(...parts: string[]): string {
  return parts.filter((p) => p !== "").join(" ");
}
