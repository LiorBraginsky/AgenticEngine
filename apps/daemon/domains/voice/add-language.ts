import { addedLanguages, addLanguage, hearsAtLast, modelKnows, VOICE_MODELS, voiceMode, type SettingChange, type VoiceChoices } from "@agentic/contracts";
import type { SpokenLang } from "@agentic/voice-wire";

export type LanguageAsked = "already" | "asked";

export interface LanguageChange extends Omit<SettingChange, "id" | "kind"> {
  key: string;
  apply(): boolean;
}

export interface LanguageWindow {
  ask(lang: SpokenLang): LanguageAsked;
  waits(lang: SpokenLang): boolean;
  close(lang: SpokenLang): void;
}

export interface LanguageSettings {
  voice(): VoiceChoices;
  save(voice: VoiceChoices): boolean;
  cloudHears(): boolean;
  absent(model: string): boolean;
  fetch(model: string): void;
  propose(change: LanguageChange): void;
}

const names = new Intl.DisplayNames("en", { type: "language" });

export const languageChangeKey = (lang: SpokenLang): string => `language:${lang}`;

export function askToAddLanguage(lang: SpokenLang, settings: LanguageSettings): LanguageAsked {
  if (addedLanguages(settings.voice()).includes(lang)) return "already";
  const { hears, missing } = needsOf(lang, settings);
  const [voice, ...more] = missing;
  const mb = missing.reduce((sum, m) => sum + m.sizeMb, 0);
  const detail = [
    ...(hears ? [] : ["The listening model you chose does not know this language."]),
    ...(voice === undefined ? [] : [more.length === 0 && voice.speaks ? `Its voice will download, ${mb} MB.` : `${mb} MB will download for it.`]),
  ].join(" ");
  const name = names.of(lang);
  settings.propose({
    key: languageChangeKey(lang),
    text: `Add ${name} to your languages`,
    ...(detail === "" ? {} : { detail }),
    accept: "Add",
    refuse: "Don't add",
    done: `${name} added`,
    apply: () => add(lang, settings),
  });
  return "asked";
}

function withLanguage(lang: SpokenLang, voice: VoiceChoices): VoiceChoices {
  voice.mode ??= voiceMode(voice);
  addLanguage(voice, lang);
  return voice;
}

function needsOf(lang: SpokenLang, settings: LanguageSettings): { hears: boolean; missing: { id: string; sizeMb: number; speaks: boolean }[] } {
  const next = withLanguage(lang, settings.voice());
  const listener = hearsAtLast(next, lang);
  const speaker = next.tts.languages[lang];
  const hears = settings.cloudHears() || modelKnows(listener, lang);
  const wanted = [speaker, ...(settings.cloudHears() || !hears ? [] : [listener])];
  const missing = VOICE_MODELS.filter((m) => wanted.includes(m.id) && settings.absent(m.id));
  return { hears, missing: missing.map(({ id, sizeMb }) => ({ id, sizeMb, speaks: id === speaker })) };
}

function add(lang: SpokenLang, settings: LanguageSettings): boolean {
  if (addedLanguages(settings.voice()).includes(lang)) return true;
  const { missing } = needsOf(lang, settings);
  if (!settings.save(withLanguage(lang, settings.voice()))) return false;
  for (const m of missing) settings.fetch(m.id);
  return true;
}
