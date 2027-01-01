import { DEFAULT_VOICE_LANGUAGE } from "@agentic/contracts";
import { byEnglishName, LANGUAGE_PACKS } from "../../onboarding/language.js";
import type { PickRow } from "../../ui/index.js";
import { field, h, setting } from "../dom.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { listed, speakerId } from "./choices.js";
import type { Screen } from "./live.js";
import { inUse } from "./menu.js";
import { languageName, modelOf } from "./models-text.js";
import { hasChoice, listenButton, NEXT_NOTE, spokenWith, type Speaker } from "./speaker.js";

export function voiceName(v: Pick<Speaker, "label" | "lang">): string {
  const language = LANGUAGE_PACKS[v.lang].english;
  const parts = v.label.split(", ");
  const place = parts.find((p) => p.startsWith(language))?.match(/\((.+)\)/)?.[1];
  const name = [...parts.filter((p) => !p.startsWith(language)), ...(place === undefined ? [] : [place])].join(", ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function alsoSpeaks(own: VoiceLanguage, spoken: readonly VoiceLanguage[]): string {
  const others = spoken.filter((l) => l !== own);
  const hard = others.filter((l) => l !== DEFAULT_VOICE_LANGUAGE).map(languageName);
  return [
    ...(others.includes(DEFAULT_VOICE_LANGUAGE) ? [`Also speaks ${languageName(DEFAULT_VOICE_LANGUAGE)}.`] : []),
    ...(hard.length > 0 ? [`May mispronounce ${listed(hard)}.`] : []),
  ].join(" ");
}

function rowsOf(s: Screen, model: VoiceModel & { voices: readonly Speaker[] }, where: string, isNamed: boolean): HTMLElement[] {
  const now = model.voices.find((v) => v.id === speakerId(s.voice, model)) ?? model.voices[0];
  if (now === undefined) return [];
  const spoken = spokenWith(s.voice, model.id);
  const known = byEnglishName([...new Set(model.voices.map((v) => v.lang))]);
  const voicesOf = (l: VoiceLanguage): Speaker[] => model.voices.filter((v) => v.lang === l);
  const here = voicesOf(now.lang);
  const save = (v: Speaker | undefined, focus: string): void => {
    if (v !== undefined && v.id !== now.id) s.edit((voice) => { voice.speakers = { ...voice.speakers, [model.id]: v.id }; }, focus);
  };
  const hint = (text: string): string | undefined => [...(isNamed ? [`${model.label}.`] : []), ...(text === "" ? [] : [text])].join(" ") || undefined;

  const languageMenu = `menu voice-language ${where} ${model.id}`;
  const languageRow = (l: VoiceLanguage): PickRow => {
    const voices = voicesOf(l);
    return { id: l, label: languageName(l), aside: voices.length === 1 ? "1 voice" : `${voices.length} voices`, isChosen: l === now.lang, pick: () => { if (l !== now.lang) save(voices[0], languageMenu); } };
  };
  const mine = spoken.filter((l) => known.includes(l));
  const others = known.filter((l) => !mine.includes(l));
  const language = known.length < 2 ? null : s.list({
    name: languageMenu,
    label: `Voice languages of ${model.label}`,
    size: "small",
    trigger: { text: languageName(now.lang), about: `Voice language: ${languageName(now.lang)}. Change` },
    foot: NEXT_NOTE,
    content: () => ({ groups: [{ name: "Your languages", rows: mine.map(languageRow) }, { name: "Other languages", rows: others.map(languageRow) }].filter((g) => g.rows.length > 0) }),
  });

  const listen = (v: Speaker, place: "list" | "row"): HTMLElement => listenButton(s, { model: model.id, voice: v.id }, v.label, place);
  const voiceMenu = `menu speaker ${where} ${model.id}`;
  const voice = here.length === 1
    ? h("div", { className: "v-only-voice" }, [h("span", { text: voiceName(now) }), listen(now, "row")])
    : s.list({
      name: voiceMenu,
      label: `Voices of ${model.label}`,
      size: "small",
      trigger: { text: voiceName(now), about: `Voice of ${model.label}: ${voiceName(now)}. Change` },
      foot: NEXT_NOTE,
      content: () => ({ groups: [{ rows: here.map((v) => ({ id: v.id, label: voiceName(v), ...inUse(v.id === now.id), side: listen(v, "list"), pick: () => save(v, voiceMenu) })) }] }),
    });
  return [
    ...(language === null ? [] : [setting("voice-sound", field("Voice language", language, hint("The language this voice speaks best.")))]),
    setting("voice-sound", field("Voice", voice, hint(alsoSpeaks(now.lang, spoken)))),
  ];
}

export function speakerRows(s: Screen, ids: readonly string[], where: string, isNamed = false): HTMLElement[] {
  const models = ids.map((id) => modelOf(s, id)).filter(hasChoice);
  return models.flatMap((model) => rowsOf(s, model, where, isNamed || models.length > 1));
}
