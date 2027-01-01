import { voiceMode } from "@agentic/contracts";
import { iconButton, tooltip } from "../../ui/index.js";
import { block, field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { VoiceLanguage } from "../types.js";
import { addLanguageRow } from "./add-language.js";
import { replyLanguage } from "./answers.js";
import { isSpokenByService, modelHere, removeLanguage, tableLanguages } from "./choices.js";
import { cloudOf, serviceLabel } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { DOWNLOADS_NOTE, hearingNotes, languageTable } from "./manual.js";
import { languageName, shortLabel } from "./models-text.js";
import { keepMode } from "./setup.js";

const OTHERS = { title: "Another language", text: "If an answer is in another language, the voice you are talking with says it when it can. Otherwise the macOS voice does." };

function removeButton(s: Screen, lang: VoiceLanguage): HTMLElement | null {
  const name = languageName(lang);
  return lang === "en" ? null : iconButton("x", `Remove ${name}`, {
    onClick: () => s.edit((voice) => { keepMode(voice); removeLanguage(voice, lang); }, "add-language"),
    attrs: { "data-remove-voice": lang },
  });
}

function speaker(s: Screen, lang: VoiceLanguage): string {
  const service = cloudOf(s.voice).speak?.service;
  return service !== undefined && isSpokenByService(s.voice, lang) ? serviceLabel(s, service) : shortLabel(s, modelHere(s.voice, "tts", lang));
}

function languageRow(s: Screen, lang: VoiceLanguage): HTMLElement {
  const row = field(languageName(lang), removeButton(s, lang) ?? h("span"), `${speaker(s, lang)} speaks it`);
  row.dataset["language"] = lang;
  return row;
}

export function languages(s: Screen): (Node | null)[] {
  const mine = tableLanguages(s.voice);
  const isManual = voiceMode(s.voice) === "manual";
  const points = [OTHERS, ...(isManual ? [{ title: "Models", text: DOWNLOADS_NOTE }] : [])];
  return [
    h("div", { className: "v-before", attrs: { "data-tip-row": "", "data-note": "languages" } }, [
      h("div", { className: "st-lead" }, [tooltip(h("span", { text: "Add only the ones you speak" }), { about: "your languages", points })]),
    ]),
    setting("spoken-languages", block(nameOf("spoken-languages"), [
      ...(isManual ? [languageTable(s, mine, removeButton)] : mine.map((l) => languageRow(s, l))),
      addLanguageRow(s, mine),
      ...(isManual ? hearingNotes(s, mine) : []),
    ])),
    block("Answers", [replyLanguage(s)]),
  ];
}
