import { afterAll, expect, test } from "bun:test";
import { VOICE_MODELS, voiceMode, type SettingsView, type TurnsView, type VoiceModelsView } from "@agentic/contracts";
import { isSpokenByService, modelHere, neededModels, speakerId, tableLanguages, type VoiceSettings } from "../../../../apps/overlay/src/settings/voice/choices.js";
import { Installation } from "../safety-net/harness.js";

const [WHISPER, PARAKEET, TUNED] = ["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3", "parakeet-tdt-0.6b-v3-uk"];
const SERVICE = "Custom provider";

const PICKED = {
  stt: PARAKEET,
  listen: { uk: TUNED },
  tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "zonos3-mini" } },
  speakers: { "kokoro-en": "bm_george", pokka: "en-gb-m" },
};
const SERVER = { services: ["custom"], custom: { baseUrl: "http://127.0.0.1:9/v1", hearModel: "ears-1", speakModel: "mouth-1", voice: "ada" } };
const HEAR = { service: "custom" };
const ADA = { service: "custom", voice: "ada", name: "Ada" };

const LOCAL_EARS = { en: PARAKEET, uk: TUNED };
const LOCAL_VOICES = { en: "kokoro-en, bm_george", uk: "zonos3-mini" };

interface Case {
  voice: { cloud?: object; [field: string]: unknown };
  hears: Record<string, string>;
  hearsFirst?: string;
  speaks: Record<string, string>;
}

const FILES: Record<string, Case> = {
  "Easy, with older choices under it": {
    voice: { ...PICKED, mode: "easy" },
    hears: { en: WHISPER, uk: WHISPER },
    speaks: { en: "pokka, en-gb-m", uk: "pokka, en-gb-m" },
  },
  "no mode, the models that were recommended once": {
    voice: { stt: WHISPER, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } },
    hears: { en: WHISPER, uk: WHISPER },
    speaks: { en: "pokka, uk", uk: "pokka, uk" },
  },
  "no mode, models of the person's own": {
    voice: PICKED,
    hears: LOCAL_EARS,
    speaks: LOCAL_VOICES,
  },
  "no mode, a service chosen once": {
    voice: { ...PICKED, cloud: { ...SERVER, hear: HEAR, speak: ADA } },
    hears: LOCAL_EARS,
    speaks: LOCAL_VOICES,
  },
  "the oldest shape, one voice per language and no list of languages": {
    voice: { stt: PARAKEET, tts: { uk: "holos-uk", en: "macos-say" } },
    hears: { en: PARAKEET, ru: PARAKEET, uk: PARAKEET },
    speaks: { en: "macos-say", ru: "qwen3-tts-ru, serena", uk: "holos-uk" },
  },
  "Manual": {
    voice: { ...PICKED, stt: WHISPER, listen: { en: PARAKEET }, mode: "manual" },
    hearsFirst: WHISPER,
    hears: { en: PARAKEET, uk: WHISPER },
    speaks: LOCAL_VOICES,
  },
  "Manual, left from a time in Cloud": {
    voice: { ...PICKED, mode: "manual", cloud: { ...SERVER, hear: HEAR, speak: ADA } },
    hears: LOCAL_EARS,
    speaks: LOCAL_VOICES,
  },
  "Cloud hears and speaks, one language kept local": {
    voice: { ...PICKED, mode: "cloud", cloud: { ...SERVER, hear: HEAR, speak: ADA, localLanguages: ["uk"] } },
    hears: { en: SERVICE, uk: SERVICE },
    speaks: { en: `${SERVICE}, Ada`, uk: "zonos3-mini" },
  },
  "Cloud only hears": {
    voice: { ...PICKED, mode: "cloud", cloud: { ...SERVER, hear: HEAR } },
    hears: { en: SERVICE, uk: SERVICE },
    speaks: LOCAL_VOICES,
  },
  "Cloud only speaks": {
    voice: { ...PICKED, mode: "cloud", cloud: { ...SERVER, speak: ADA } },
    hears: LOCAL_EARS,
    speaks: { en: `${SERVICE}, Ada`, uk: `${SERVICE}, Ada` },
  },
  "Cloud with nothing chosen": {
    voice: { ...PICKED, mode: "cloud", cloud: SERVER },
    hears: LOCAL_EARS,
    speaks: LOCAL_VOICES,
  },
};

const inst = new Installation();
afterAll(async () => { await inst.dispose(); });

const withSpeaker = (voice: VoiceSettings, id: string): string => {
  const model = VOICE_MODELS.find((m) => m.id === id);
  const speaker = model && speakerId(voice, model);
  return speaker === undefined ? id : `${id}, ${speaker}`;
};

function shownBySettings(voice: VoiceSettings): Pick<Case, "hears" | "speaks"> {
  const languages = tableLanguages(voice);
  const named = (of: (l: (typeof languages)[number]) => string): Record<string, string> => Object.fromEntries(languages.map((l) => [l, of(l)]));
  const hearsHere = neededModels(voice, voiceMode(voice)).hear.length > 0;
  return {
    hears: named((l) => (hearsHere ? modelHere(voice, "stt", l) : SERVICE)),
    speaks: named((l) => (isSpokenByService(voice, l) ? `${SERVICE}, ${voice.cloud?.speak?.name}` : withSpeaker(voice, modelHere(voice, "tts", l)))),
  };
}

const isLocal = (name: string): boolean => !name.startsWith(SERVICE);
const model = (name: string): string => name.split(", ")[0] ?? name;

for (const [name, { voice, hears, hearsFirst = hears["en"], speaks }] of Object.entries(FILES)) {
  test(`${name}: opens with the same hearing model and the same voices, also after a save and a restart`, async () => {
    inst.writeData("settings.json", JSON.stringify({ version: 1, voice }));
    for (const when of ["opened", "saved and opened again"]) {
      const d = await inst.start();
      try {
        const view = (await d.api<SettingsView>("GET", "/settings")).body;
        const { voice: turns } = (await d.api<TurnsView>("GET", "/settings/turns")).body;
        const { inUse } = (await d.api<VoiceModelsView>("GET", "/settings/voice-models")).body;
        expect({ when, error: view.status.loadError, ...shownBySettings(view.settings.voice) }).toEqual({ when, error: null, hears, speaks });
        const used = [...Object.values(hears), ...Object.values(speaks)].filter(isLocal).map(model);
        expect({ when, hearsFirst: turns.stt, speaks: Object.fromEntries(Object.keys(speaks).map((l) => [l, turns.tts[l]])) }).toEqual({ when, hearsFirst: hearsFirst ?? "", speaks: Object.fromEntries(Object.entries(speaks).map(([l, by]) => [l, model(by)])) });
        expect(view.settings.voice.cloud).toEqual(voice.cloud as never);
        expect(inUse).toEqual(expect.arrayContaining(used));
        expect(inUse.filter((id) => id !== "macos-say" && !used.includes(id))).toEqual([]);
        expect((await d.api("PUT", "/settings", view.settings)).status).toBe(200);
      } finally {
        await inst.stop();
      }
    }
  }, 60_000);
}
