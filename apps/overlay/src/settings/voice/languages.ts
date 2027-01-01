import { voiceMode } from "@agentic/contracts";
import { iconButton, tooltip } from "../../ui/index.js";
import { block, field, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { VoiceLanguage } from "../types.js";
import { addLanguageRow } from "./add-language.js";
import { replyLanguage } from "./answers.js";
import { removeLanguage, tableLanguages } from "./choices.js";
import { modelsProblem } from "./disk.js";
import type { Screen } from "./live.js";
import { DOWNLOADS_NOTE, hearingNotes, languageTable } from "./manual.js";
import { languageName } from "./models-text.js";
import { keepMode } from "./setup.js";
import { speaksNow } from "./speaks-now.js";
import { unheardNote } from "./unheard.js";

const OTHERS = { title: "Another language", text: "If an answer is in another language, the voice you are talking with says it when it can. Otherwise the macOS voice does." };

function removeButton(s: Screen, lang: VoiceLanguage): HTMLElement | null {
  const name = languageName(lang);
  return lang === "en" ? null : iconButton("x", `Remove ${name}`, {
    onClick: () => s.edit((voice) => { keepMode(voice); removeLanguage(voice, lang); }, "add-language"),
    attrs: { name: `remove ${lang}`, "data-remove-voice": lang },
  });
}

function languageRow(s: Screen, lang: VoiceLanguage): HTMLElement {
  return s.island(() => JSON.stringify(speaksNow(s, lang)), () => {
    const { text, tips } = speaksNow(s, lang);
    const row = field(languageName(lang), removeButton(s, lang) ?? h("span"), text, false, tips);
    row.dataset["language"] = lang;
    return row;
  });
}

export function languages(s: Screen): (Node | null)[] {
  const mine = tableLanguages(s.voice);
  const isManual = voiceMode(s.voice) === "manual";
  const points = [OTHERS, ...(isManual ? [{ title: "Models", text: DOWNLOADS_NOTE }] : [])];
  return [
    h("div", { className: "v-before", attrs: { "data-tip-row": "", "data-note": "languages" } }, [
      h("div", { className: "st-lead" }, [tooltip(h("span", { text: "Add only the ones you speak" }), { about: "your languages", points })]),
    ]),
    modelsProblem(s),
    setting("spoken-languages", block(nameOf("spoken-languages"), [
      ...(isManual ? [languageTable(s, mine, removeButton)] : mine.map((l) => languageRow(s, l))),
      addLanguageRow(s, mine),
      ...(isManual ? hearingNotes(s, mine) : [unheardNote(s, mine)]),
    ])),
    block("Answers", [replyLanguage(s)]),
  ];
}
