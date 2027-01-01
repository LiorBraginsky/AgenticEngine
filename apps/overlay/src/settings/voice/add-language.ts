import { addLanguage, recommendedVoice, voiceMode } from "@agentic/contracts";
import { byEnglishName, formatSize, LANGUAGE_PACKS } from "../../onboarding/language.js";
import type { PickRow } from "../../ui/index.js";
import { h } from "../dom.js";
import { VOICE_LANGUAGES, type VoiceLanguage } from "../types.js";
import { isSpokenByService } from "./choices.js";
import { cloudOf, isNotListed, serviceLabel } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { loadFor } from "./load-control.js";
import { labelOf } from "./models-text.js";
import { keepMode } from "./setup.js";

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function findLanguages(q: string, among: readonly VoiceLanguage[]): VoiceLanguage[] {
  const wanted = plain(q);
  const starts = (l: VoiceLanguage): boolean => [LANGUAGE_PACKS[l].english, LANGUAGE_PACKS[l].name].some((n) => plain(n).startsWith(wanted));
  const found = byEnglishName(among).filter((l) => plain(`${LANGUAGE_PACKS[l].english} ${LANGUAGE_PACKS[l].name}`).includes(wanted));
  return [...found.filter(starts), ...found.filter((l) => !starts(l))];
}

function add(s: Screen, lang: VoiceLanguage): void {
  s.edit((voice) => {
    keepMode(voice);
    addLanguage(voice, lang);
  }, voiceMode(s.voice) === "manual" ? `menu speak ${lang}` : "add-language");
  if (!isSpokenByService(s.voice, lang)) s.fetch([recommendedVoice(lang)]);
}

function voiceNote(s: Screen, lang: VoiceLanguage): string {
  const service = cloudOf(s.voice).speak?.service;
  if (service !== undefined && isSpokenByService(s.voice, lang)) return `${isNotListed(s, service, lang) ? "Not listed. " : ""}${serviceLabel(s, service)} will speak it`;
  const id = recommendedVoice(lang);
  const load = loadFor(s, { ids: [id] });
  return load.at === "missing" ? `${labelOf(s, id)}, ${formatSize(load.mb)} to download` : labelOf(s, id);
}

function rowFor(s: Screen, lang: VoiceLanguage): PickRow {
  const { english, name } = LANGUAGE_PACKS[lang];
  return {
    id: lang,
    label: english,
    note: s.island(() => voiceNote(s, lang), () => h("span", { text: voiceNote(s, lang) })),
    ...(name === english ? {} : { aside: h("span", { text: name, attrs: { lang } }) }),
    pick: () => add(s, lang),
  };
}

export function addLanguageRow(s: Screen, shown: readonly VoiceLanguage[]): HTMLElement | null {
  const addable = VOICE_LANGUAGES.filter((l) => !shown.includes(l));
  if (addable.length === 0) return null;
  const box = s.list({
    name: "add-language",
    label: "Languages you can add",
    look: "plain",
    trigger: { text: "Add a language", lead: "plus" },
    find: { label: "Find a language" },
    content: (q) => {
      const found = findLanguages(q, addable);
      return { groups: [{ rows: found.map((l) => rowFor(s, l)), ...(found.length === 0 ? { status: `No language with this name. Engine speaks ${VOICE_LANGUAGES.length} languages.` } : {}) }] };
    },
  });
  box.classList.add("v-add");
  return box;
}
