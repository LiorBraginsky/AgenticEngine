import { voiceMode } from "@agentic/contracts";
import { byEnglishName, LANGUAGE_PACKS } from "../../onboarding/language.js";
import type { DropdownOption } from "../../ui/index.js";
import { block, choice, row, select } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { SPEECH_SPEEDS, type ReplyLanguage, type SpeechSpeed } from "../types.js";
import { cloudOf, serviceLabel } from "./cloud-choice.js";
import type { Screen } from "./live.js";

export const REPLY_LANGUAGE_NOTE = "You can always speak in any language; this only sets the language of replies.";

const SPEED_LABELS: Readonly<Record<SpeechSpeed, string>> = { slow: "Slow", normal: "Normal", fast: "Fast" };

const languageOption = (l: ReplyLanguage): DropdownOption<ReplyLanguage> => {
  if (l === "auto") return { value: l, label: "Same as I speak" };
  const { english, name } = LANGUAGE_PACKS[l];
  return { value: l, label: english, ...(english === name ? {} : { aside: name, lang: l }) };
};

function speedNote(s: Screen): string {
  const away = voiceMode(s.voice) === "cloud" ? cloudOf(s.voice).speak : undefined;
  return away === undefined ? "For every voice." : `For every voice. ${serviceLabel(s, away.service)} may keep its own speed in some languages.`;
}

export function answers(s: Screen): HTMLElement {
  const speeds = choice("voice-speed", nameOf("speaking-speed"), SPEECH_SPEEDS.map((v) => ({ value: v, label: SPEED_LABELS[v] })), s.voice.speed ?? "normal", (v) => s.edit((voice) => { voice.speed = v; }));
  const languages = byEnglishName(s.view.catalog.replyLanguages.filter((l) => l !== "auto"));
  const reply = select<ReplyLanguage>({
    label: nameOf("reply-language"),
    name: "replyLanguage",
    options: ["auto" as const, ...languages].map(languageOption),
    value: s.voice.replyLanguage,
    onChange: (v) => s.edit((voice) => { voice.replyLanguage = v; }),
  });
  return block("Answers", [row("speaking-speed", speeds, speedNote(s)), row("reply-language", reply, REPLY_LANGUAGE_NOTE)]);
}
