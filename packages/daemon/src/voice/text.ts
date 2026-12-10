/**
 * Text helpers for voice: guess the language of a transcript and turn a brain reply into a few
 * speakable sentences (spec voice-in-app-v1, "Risks": long answers are cut for speech; the full
 * answer stays in the card).
 */
import type { SpokenLang } from "@agentic/voice-wire";

/**
 * Common words only one of the two languages uses. Parakeet gives no language id, and short
 * Russian phrases often have none of ы/э/ъ/ё ("Привет, как дела"), so letters alone heard them as
 * Ukrainian and the reply came in the Ukrainian voice. Keep in step with voice_worker.py.
 */
const RU_WORDS = new Set(
  "и что как это кто ты привет нет да спасибо хорошо пожалуйста сейчас меня мне его она они можно нужно только тоже очень сегодня здесь где когда почему если или вот был была было будет надо какой какая открой сделай".split(" "),
);
const UK_WORDS = new Set(
  "і й що як це хто ти ні дякую добре мені зараз можна треба тільки теж дуже сьогодні тут де коли чому якщо або він вона вони був була було буде ось який яка відкрий увімкни зроби".split(" "),
);

/**
 * Guess a transcript's language: і/ї/є/ґ → uk, ы/э/ъ/ё → ru; otherwise Cyrillic goes by which
 * language's common words it has more of (ties → uk); no Cyrillic → en.
 */
export function detectLang(text: string): SpokenLang {
  const low = text.toLowerCase();
  if (/[іїєґ]/u.test(low)) return "uk";
  if (/[ыэъё]/u.test(low)) return "ru";
  if (!/[а-я]/u.test(low)) return "en";
  let ru = 0;
  let uk = 0;
  for (const w of low.match(/[а-яіїєґʼ']+/gu) ?? []) {
    if (RU_WORDS.has(w)) ru++;
    if (UK_WORDS.has(w)) uk++;
  }
  return ru > uk ? "ru" : "uk";
}

export const MAX_SPOKEN_SENTENCES = 3;
export const MAX_SPOKEN_CHARS = 400;

/** Strips markdown, code and URLs so TTS does not read symbols aloud. */
export function speakableText(raw: string): string {
  let t = raw;
  t = t.replace(/```[\s\S]*?(```|$)/g, " "); // fenced code blocks (also an unclosed one)
  t = t.replace(/`([^`\n]*)`/g, "$1"); // inline code: keep the words
  // Link and image targets have no spaces (an optional "title" aside), so a stray `](` can't
  // swallow a sentence the stream already spoke.
  t = t.replace(/!\[([^\][]*)\]\([^()\s]*(?:\s+"(?:[^"\n.!?…]|[.!?…](?!\s))*")?\)/g, "$1"); // images → alt text
  t = t.replace(/\[([^\][]*)\]\([^()\s]*(?:\s+"(?:[^"\n.!?…]|[.!?…](?!\s))*")?\)/g, "$1"); // links → link text
  t = t.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " "); // bare URLs
  // html tags: a tag name, then attributes with no sentence end inside, so `i<n. … i>n` or arrows
  // never swallow a sentence the stream already spoke.
  t = t.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s(?:[^<>\n.!?…]|[.!?…](?!\s))*)?\/?>/g, " ");
  t = t.replace(/^\s{0,3}(?:#{1,6}|>+|[-*+•]|\d+[.)])\s+/gm, ""); // headings, quotes, list markers
  t = t.replace(/^\s*(?:[-*_]\s*){3,}$/gm, " "); // horizontal rules
  t = t.replace(/\|/g, " "); // table pipes
  t = t.replace(/[*_~#`[\]]+/g, ""); // emphasis and stray markers (also an unclosed ` or [)
  t = t.replace(/\s+/g, " ");
  return t.trim();
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * The sentences to speak for a reply: at most MAX_SPOKEN_SENTENCES and MAX_SPOKEN_CHARS in total.
 * A first sentence longer than the char cap is cut at a word boundary.
 */
export function speakableSentences(raw: string): string[] {
  const all = splitSentences(speakableText(raw));
  const out: string[] = [];
  let used = 0;
  for (const s of all) {
    if (out.length >= MAX_SPOKEN_SENTENCES) break;
    const extra = (out.length ? 1 : 0) + s.length;
    if (used + extra > MAX_SPOKEN_CHARS) {
      if (out.length === 0) {
        const cut = s.slice(0, MAX_SPOKEN_CHARS);
        const sp = cut.lastIndexOf(" ");
        out.push((sp > MAX_SPOKEN_CHARS / 2 ? cut.slice(0, sp) : cut).trimEnd() + "…");
      }
      break;
    }
    out.push(s);
    used += extra;
  }
  return out;
}

/**
 * Cuts a reply that is still streaming into speakable sentences, as soon as each one is finished
 * (the next one has started, or the round ended). Same cleanup and the same budget as
 * speakableSentences, counted over the whole reply.
 */
export class SentenceStream {
  private round = "";
  private emittedInRound = 0;
  private count = 0;
  private chars = 0;

  /** New text; returns the sentences it finished. */
  push(delta: string): string[] {
    this.round += delta;
    if (this.full) return []; // budget used up: no need to re-scan the round
    const sents = splitSentences(speakableText(this.round));
    const finished = sents.length - 1; // a sentence is finished once the next one has text (list markers and inline code settle by then)
    return this.take(sents, finished);
  }

  /** The model round ended: its last sentence is finished too. The next round starts afresh. */
  endRound(): string[] {
    const sents = splitSentences(speakableText(this.round));
    const out = this.take(sents, sents.length);
    this.round = "";
    this.emittedInRound = 0;
    return out;
  }

  /** True once the spoken budget is used up. */
  get full(): boolean {
    return this.count >= MAX_SPOKEN_SENTENCES || this.chars >= MAX_SPOKEN_CHARS;
  }

  private take(sents: string[], finished: number): string[] {
    const out: string[] = [];
    while (this.emittedInRound < finished) {
      const s = sents[this.emittedInRound++]!;
      if (this.full) continue;
      const extra = (this.count ? 1 : 0) + s.length;
      if (this.chars + extra > MAX_SPOKEN_CHARS) {
        this.count = MAX_SPOKEN_SENTENCES; // over the char budget: stop here (no half sentences)
        continue;
      }
      this.count++;
      this.chars += extra;
      out.push(s);
    }
    return out;
  }
}
