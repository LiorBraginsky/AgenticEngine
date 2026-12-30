import type { SpokenLang } from "@agentic/voice-wire";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { WRITTEN_WITHOUT_SPACES } from "./text.js";

const MIN_SHARED_START = 4;
const ALIKE = 0.65;

interface Name {
  lang: SpokenLang;
  words: string[];
}

const plain = (text: string): string => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/gu, "");
const wordsIn = (text: string): string[] => text.match(/[\p{L}\p{M}]+/gu) ?? [];
const wholeWords = (text: string): string[] => wordsIn(plain(text).replace(/['’\u02bc]/gu, ""));

let known: readonly Name[] | undefined;

function names(): readonly Name[] {
  return (known ??= [...VOICE_LANGUAGES, "zh-Hant"].flatMap((locale) => {
    const display = new Intl.DisplayNames(locale, { type: "language" });
    const all = VOICE_LANGUAGES.map((lang) => ({ lang, words: wholeWords(display.of(lang) ?? "") }));
    const saysLanguage = (word: string): boolean => all.filter((n) => n.words.includes(word)).length > all.length / 2;
    return all.map(({ lang, words }) => ({ lang, words: words.filter((w) => !saysLanguage(w)) })).filter((n) => n.words.length > 0);
  }));
}

function likeness(said: string, name: string): number {
  if (said === name) return 1;
  let shared = 0;
  while (shared < said.length && said[shared] === name[shared]) shared++;
  if (said.endsWith(name)) shared = name.length;
  return shared < MIN_SHARED_START ? 0 : (2 * shared) / (said.length + name.length);
}

export function languagesNamed(text: string): Set<SpokenLang> {
  const letters = plain(text);
  const found = new Set(names().filter(({ words }) => WRITTEN_WITHOUT_SPACES.test(words[0] ?? "") && letters.includes(words.join(""))).map((n) => n.lang));
  for (const said of [wholeWords(text), wordsIn(letters)]) {
    for (let at = 0; at < said.length; ) {
      const here = names().map(({ lang, words }) => ({ lang, length: words.length, alike: Math.min(...words.map((w, i) => likeness(said[at + i] ?? "", w))) }));
      const alike = Math.max(...here.map((n) => n.alike));
      const best = alike < ALIKE ? [] : here.filter((n) => n.alike === alike);
      for (const { lang } of best) found.add(lang);
      at += Math.max(1, ...best.map((n) => n.length));
    }
  }
  return found;
}
