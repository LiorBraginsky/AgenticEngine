import { recommendedVoice } from "@agentic/contracts";
import { byEnglishName, formatSize, LANGUAGE_PACKS } from "../../onboarding/language.js";
import { icon } from "../../ui/ds.js";
import { h, setting } from "../dom.js";
import { VOICE_LANGUAGES, type VoiceLanguage } from "../types.js";
import { addLanguage } from "./choices.js";
import type { Screen } from "./live.js";
import { loadFor } from "./load-control.js";
import { labelOf } from "./models-text.js";

const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function findLanguages(q: string, among: readonly VoiceLanguage[]): VoiceLanguage[] {
  const wanted = plain(q);
  const starts = (l: VoiceLanguage): boolean => [LANGUAGE_PACKS[l].english, LANGUAGE_PACKS[l].name].some((n) => plain(n).startsWith(wanted));
  const found = byEnglishName(among).filter((l) => plain(`${LANGUAGE_PACKS[l].english} ${LANGUAGE_PACKS[l].name}`).includes(wanted));
  return [...found.filter(starts), ...found.filter((l) => !starts(l))];
}

function add(s: Screen, lang: VoiceLanguage): void {
  s.edit((voice) => {
    voice.mode ??= "manual";
    addLanguage(voice, lang);
  }, `menu speak ${lang}`);
  s.fetch([recommendedVoice(lang)]);
}

function voiceNote(s: Screen, lang: VoiceLanguage): string {
  const id = recommendedVoice(lang);
  const load = loadFor(s, { ids: [id] });
  return load.at === "missing" ? `${labelOf(s, id)}, ${formatSize(load.mb)} to download` : labelOf(s, id);
}

function results(s: Screen, q: string, addable: readonly VoiceLanguage[]): HTMLElement {
  const found = findLanguages(q, addable);
  if (found.length === 0) {
    return h("p", { className: "hint v-find-none", attrs: { role: "status" }, text: `No language with this name. Engine speaks ${VOICE_LANGUAGES.length} languages.` });
  }
  return h("div", { className: "v-find-list", attrs: { role: "group", "aria-label": "Languages you can add" } }, found.map((l) => {
    const b = h("button", { className: "v-item", attrs: { type: "button", name: `add ${l}`, "data-add": l } }, [
      h("span", { className: "v-find-name" }, [
        h("span", { className: "v-item-title", text: LANGUAGE_PACKS[l].english }),
        LANGUAGE_PACKS[l].name === LANGUAGE_PACKS[l].english ? null : h("span", { className: "v-item-note", text: LANGUAGE_PACKS[l].name, attrs: { lang: l } }),
      ]),
      s.island(() => voiceNote(s, l), () => h("span", { className: "v-item-note", text: voiceNote(s, l) })),
    ]);
    b.addEventListener("click", () => add(s, l));
    return b;
  }));
}

export function addLanguageRow(s: Screen, shown: readonly VoiceLanguage[]): HTMLElement | null {
  const addable = VOICE_LANGUAGES.filter((l) => !shown.includes(l));
  if (addable.length === 0) return null;
  const q = s.ui.adding;
  if (q === null) {
    const b = h("button", { className: "v-add", attrs: { type: "button", name: "add-language" } }, [icon("plus", 16), h("span", { text: "Add a language" })]);
    b.addEventListener("click", () => s.set({ adding: "" }, "find-language"));
    return setting("speaks-with", b);
  }
  const input = h("input", { attrs: { type: "text", name: "find-language", placeholder: "Find a language", "aria-label": "Find a language", autocomplete: "off", spellcheck: "false" } });
  input.value = q;
  input.addEventListener("input", () => s.set({ adding: input.value }));
  const close = h("button", { className: "v-remove", attrs: { type: "button", "aria-label": "Close the list of languages" } }, [icon("x", 14)]);
  const shut = (): void => s.set({ adding: null }, "add-language");
  close.addEventListener("click", shut);
  const box = h("div", { className: "v-find" }, [h("div", { className: "v-find-field" }, [icon("search", 16), input, close]), results(s, q, addable)]);
  box.addEventListener("keydown", (e) => {
    const all = [input, ...box.querySelectorAll<HTMLElement>("[data-add]")];
    const at = all.findIndex((b) => b === document.activeElement);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const first = findLanguages(input.value, addable)[0];
    if (e.key === "Escape") shut();
    else if (step !== 0) all[(at + step + all.length) % all.length]?.focus();
    else if (e.key === "Enter" && !e.isComposing && document.activeElement === input && first !== undefined) add(s, first);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  return setting("speaks-with", box);
}
