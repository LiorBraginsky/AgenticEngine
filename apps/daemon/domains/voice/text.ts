import { SpokenLang } from "@agentic/voice-wire";
import { withoutMemoryMarks } from "../providers/index.js";

const LANGS = SpokenLang.options;

const ALPHABET: Record<SpokenLang, string> = {
  uk: "абвгґдеєжзиіїйклмнопрстуфхцчшщьюяʼ",
  en: "abcdefghijklmnopqrstuvwxyz",
  ru: "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
};

const letters = (text: string): string[] => text.toLowerCase().match(/\p{L}/gu) ?? [];

export function readableBy(text: string, lang: SpokenLang): boolean {
  return letters(text).some((c) => ALPHABET[lang].includes(c));
}

export function ownScriptText(sentence: string): string {
  const rest = sentence.replace(/\p{Script=Latin}/gu, "");
  return /\p{L}/u.test(rest) ? rest : sentence;
}

type Scores = (text: string, opts: { only: string[] }) => { lang: string; accuracy: number }[];
let scoresOf: Scores | undefined;

export async function loadLangStats(): Promise<void> {
  try {
    scoresOf ??= (await import("tinyld")).detectAll;
  } catch (err) {
    console.warn(`[voice] language statistics did not load, going by alphabets alone: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const CLEAR_LEAD = 0.5;

export function identifyLang(text: string, prefer: readonly (SpokenLang | undefined)[] = []): SpokenLang {
  const part = ownScriptText(text);
  const own = letters(part);
  const kept = prefer.filter((l): l is SpokenLang => l !== undefined);
  const whole = LANGS.filter((l) => own.length > 0 && own.every((c) => ALPHABET[l].includes(c)));
  const pool = whole.length > 0 ? whole : LANGS.filter((l) => own.some((c) => ALPHABET[l].includes(c)));
  const settled = kept.find((l) => pool.includes(l)) ?? pool[0] ?? kept[0] ?? "en";
  if (pool.length < 2 || !scoresOf) return settled;
  const scores = new Map(scoresOf(part, { only: pool }).map((s) => [s.lang, s.accuracy]));
  const ranked = pool.map((l) => ({ l, score: scores.get(l) ?? 0 })).sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  return best && next && best.score - next.score >= CLEAR_LEAD ? best.l : settled;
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
    .split(/(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function speakableSentences(raw: string): string[] {
  return splitSentences(speakableText(raw)).flatMap(speechPieces);
}

export function notYetSaid(said: readonly string[], sentences: readonly string[]): string[] {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const left = new Map<string, number>();
  for (const k of said.map(key)) left.set(k, (left.get(k) ?? 0) + 1);
  return sentences.filter((s) => {
    const n = left.get(key(s)) ?? 0;
    if (n > 0) left.set(key(s), n - 1);
    return n === 0;
  });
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

  push(delta: string): string[] {
    this.round += delta;
    const sents = splitSentences(speakableText(this.round));
    const finished = sents.length - 1;
    return this.take(sents, finished);
  }

  endRound(): string[] {
    const sents = splitSentences(speakableText(this.round));
    const out = this.take(sents, sents.length);
    this.round = "";
    this.emittedInRound = 0;
    return out;
  }

  dropRound(): void {
    this.round = "";
    this.emittedInRound = 0;
  }

  private take(sents: string[], finished: number): string[] {
    const out: string[] = [];
    while (this.emittedInRound < finished) out.push(...speechPieces(sents[this.emittedInRound++]!));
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
  const sep = first.indexOf("__");
  if (sep > 0) {
    const app = first.slice(0, sep).replace(/[_-]+/g, " ").trim().slice(0, 40);
    return `Using ${app.charAt(0).toUpperCase()}${app.slice(1)}…`;
  }
  return "Working…";
}
