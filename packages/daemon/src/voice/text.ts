/**
 * Text helpers for voice: guess the language of a transcript and turn a brain reply into a few
 * speakable sentences (spec voice-in-app-v1, "Risks": long answers are cut for speech; the full
 * answer stays in the card).
 */
import type { SpokenLang } from "@agentic/voice-wire";
import { withoutMemoryMarks } from "../providers/memory-block.js";

/**
 * Parakeet gives no language id, so a plain letter guess picks the reply voice in auto mode (same
 * rule as the worker's detect_lang): і/ї/є/ґ → uk, ы/э/ъ/ё → ru, other Cyrillic → uk, else en.
 * No per-language tuning: a user it guesses badly for sets the reply language or picks another model.
 */
export function detectLang(text: string): SpokenLang {
  const low = text.toLowerCase();
  if (/[іїєґ]/u.test(low)) return "uk";
  if (/[ыэъё]/u.test(low)) return "ru";
  if (/[а-я]/u.test(low)) return "uk";
  return "en";
}

/**
 * The voice for a text (a sentence of a reply, a ritual's name, a reminder): the conversation's
 * language, unless the text is mostly in the other script (Latin vs Cyrillic),
 * which that language's voice could not read. Same letter rule as detectLang; no letters → keep.
 */
export function langForText(text: string, conversation: SpokenLang): SpokenLang {
  const cyr = (text.match(/[\p{Script=Cyrillic}]/gu) ?? []).length;
  const lat = (text.match(/[\p{Script=Latin}]/gu) ?? []).length;
  if (cyr === 0 && lat === 0) return conversation;
  const textCyr = cyr > lat;
  const convCyr = conversation !== "en";
  // Same script: the conversation's voice, unless the text has letters only the other Cyrillic
  // language uses (the same letters detectLang goes by).
  if (textCyr === convCyr) return textCyr && /[іїєґыэъё]/iu.test(text) ? detectLang(text) : conversation;
  return textCyr ? detectLang(text) : "en";
}

/** True when `text` has letters in the script `lang` is written in (its voice can read some of it). */
export function readableBy(text: string, lang: SpokenLang): boolean {
  return (lang === "en" ? /\p{Script=Latin}/u : /\p{Script=Cyrillic}/u).test(text);
}

/**
 * The part of a sentence that tells its language. Latin words are embedded in sentences of every
 * other script ("відкрив pull request у GitHub"), almost never the other way round, so a sentence
 * with any letters outside Latin is judged by those alone, however many Latin letters it has.
 */
export function ownScriptText(sentence: string): string {
  const rest = sentence.replace(/\p{Script=Latin}/gu, "");
  return /\p{L}/u.test(rest) ? rest : sentence;
}

/** The voice for one sentence of a reply: langForText over the part that tells its language. */
export function sentenceLang(sentence: string, current: SpokenLang): SpokenLang {
  return langForText(ownScriptText(sentence), current);
}

export const MAX_SPOKEN_SENTENCES = 3;
export const MAX_SPOKEN_CHARS = 400;

/** Strips markdown, code and URLs so TTS does not read symbols aloud. */
export function speakableText(raw: string): string {
  let t = withoutMemoryMarks(raw); // the brain's "used memory" mark is never read aloud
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

  /** The model round ended and its unfinished last sentence is not to be spoken. The next round starts afresh. */
  dropRound(): void {
    this.round = "";
    this.emittedInRound = 0;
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

/**
 * A tool round that only writes memory: its text ("I'll remember that") is not spoken, because
 * the tool answers at once and the next round says what was done. Speaking both gave two
 * confirmations in a row (live test 2026-12-14).
 */
export function memoryWriteRound(tools: readonly string[]): boolean {
  return tools.length > 0 && tools.every((t) => t === "memory_remember" || t === "memory_forget");
}

/** Caption frames carry at most this many characters (voice-wire caps them at 4000). */
export const MAX_CAPTION_CHARS = 2_000;

/** A caption's text, cut to its last MAX_CAPTION_CHARS (the pill shows the end of it). */
export function captionText(text: string): string {
  return text.length <= MAX_CAPTION_CHARS ? text : `…${text.slice(text.length - MAX_CAPTION_CHARS + 1)}`;
}

/**
 * What the Engine is doing, from the tool names of one model round ("Searching memory…").
 * Connector tools are `<connectorId>__<tool>`: the connector id names the app. Names only.
 */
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
