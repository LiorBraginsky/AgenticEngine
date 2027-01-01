import { voiceMode } from "@agentic/contracts";
import { byEnglishName, LANGUAGE_PACKS } from "../../onboarding/language.js";
import type { DropdownOption, TooltipPoint } from "../../ui/index.js";
import { choice, row, select } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { SPEECH_SPEEDS, type ReplyLanguage, type SpeechSpeed } from "../types.js";
import { cloudOf, serviceLabel } from "./cloud-choice.js";
import type { Screen } from "./live.js";

export const REPLY_LANGUAGE_NOTE = "Only for answers, not for listening";

const SPEED_LABELS: Readonly<Record<SpeechSpeed, string>> = { slow: "Slow", normal: "Normal", fast: "Fast" };

const languageOption = (l: ReplyLanguage): DropdownOption<ReplyLanguage> => {
  if (l === "auto") return { value: l, label: "Same as I speak" };
  const { english, name } = LANGUAGE_PACKS[l];
  return { value: l, label: english, ...(english === name ? {} : { aside: name, lang: l }) };
};

function speedNote(s: Screen): { note: string; tips?: TooltipPoint[] } {
  const away = voiceMode(s.voice) === "cloud" ? cloudOf(s.voice).speak : undefined;
  if (away === undefined) return { note: "For every voice" };
  const service = serviceLabel(s, away.service);
  return { note: `${service} may keep its own speed`, tips: [{ title: "For every voice", text: `In some languages ${service} may keep its own speed.` }] };
}

export function speakingSpeed(s: Screen): HTMLElement {
  const speeds = choice("voice-speed", nameOf("speaking-speed"), SPEECH_SPEEDS.map((v) => ({ value: v, label: SPEED_LABELS[v] })), s.voice.speed ?? "normal", (v) => s.edit((voice) => { voice.speed = v; }));
  const { note, tips } = speedNote(s);
  return row("speaking-speed", speeds, note, nameOf("speaking-speed"), tips);
}

export function replyLanguage(s: Screen): HTMLElement {
  const languages = byEnglishName(s.view.catalog.replyLanguages.filter((l) => l !== "auto"));
  const reply = select<ReplyLanguage>({
    label: nameOf("reply-language"),
    name: "replyLanguage",
    options: ["auto" as const, ...languages].map(languageOption),
    value: s.voice.replyLanguage,
    onChange: (v) => s.edit((voice) => { voice.replyLanguage = v; }),
  });
  return row("reply-language", reply, REPLY_LANGUAGE_NOTE);
}
