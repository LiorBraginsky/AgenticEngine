/**
 * Text helpers for voice: guess the language of a transcript and turn a brain reply into a few
 * speakable sentences (spec voice-in-app-v1, "Risks": long answers are cut for speech; the full
 * answer stays in the card).
 */
import type { SpokenLang } from "@agentic/voice-wire";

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

export const MAX_SPOKEN_SENTENCES = 3;
export const MAX_SPOKEN_CHARS = 400;

/** Strips markdown, code and URLs so TTS does not read symbols aloud. */
export function speakableText(raw: string): string {
  let t = raw;
  t = t.replace(/```[\s\S]*?(```|$)/g, " "); // fenced code blocks (also an unclosed one)
  t = t.replace(/`([^`\n]*)`/g, "$1"); // inline code: keep the words
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1"); // images → alt text
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"); // links → link text
  t = t.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " "); // bare URLs
  t = t.replace(/<[^>]+>/g, " "); // html tags
  t = t.replace(/^\s{0,3}(?:#{1,6}|>+|[-*+•]|\d+[.)])\s+/gm, ""); // headings, quotes, list markers
  t = t.replace(/^\s*(?:[-*_]\s*){3,}$/gm, " "); // horizontal rules
  t = t.replace(/\|/g, " "); // table pipes
  t = t.replace(/[*_~#]+/g, ""); // emphasis and stray markers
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
