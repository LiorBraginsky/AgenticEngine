import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_HELPERS, VOICE_LANGUAGES, VOICE_MODELS, type VoiceLanguage } from "@agentic/contracts";
import { SPEECH_ADAPTERS } from "../../../../apps/daemon/domains/models/index.js";
import { defaultSettings, newlyChosenModels, noLongerChosenModels, VoiceModelLibrary, voiceModelsNeeded } from "../../../../apps/daemon/domains/settings/index.js";
import { newlyNeeded, resumedBy, withKnownServices, type VoiceSettings } from "../../../../apps/overlay/src/settings/voice/choices.js";
import { cutShortIn } from "../../../../apps/overlay/src/settings/voice/load.js";

const PAIRS = 3000;
const SERVICES = SPEECH_ADAPTERS.map((a) => ({ id: a.id, hears: a.hear !== undefined, speaks: a.speak !== undefined }));
const idsOf = (stage: "stt" | "tts"): string[] => VOICE_MODELS.filter((m) => m.stage === stage).map((m) => m.id);

function dice(seed: number) {
  let a = seed;
  const next = (): number => {
    a = (Math.imul(a, 1103515245) + 12345) & 0x7fffffff;
    return a / 0x80000000;
  };
  return { chance: (p: number): boolean => next() < p, one: <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]! };
}

function randomVoice({ chance, one }: ReturnType<typeof dice>): VoiceSettings {
  const some = (p: number): VoiceLanguage[] => VOICE_LANGUAGES.filter(() => chance(p));
  const service = (): string => one([...SERVICES.map((x) => x.id), "gone"]);
  const [hear, speak] = [service(), service()];
  return {
    ...defaultSettings().voice,
    ...(chance(0.9) ? { mode: one(["easy", "manual", "cloud"] as const) } : {}),
    stt: one(idsOf("stt")),
    tts: { default: one(idsOf("tts")), languages: Object.fromEntries(some(0.1).map((l) => [l, one(idsOf("tts"))])) },
    listen: Object.fromEntries(some(0.1).map((l) => [l, one(idsOf("stt"))])),
    cloud: {
      services: [hear, speak].filter(() => chance(0.8)),
      ...(chance(0.6) ? { hear: { service: hear } } : {}),
      ...(chance(0.6) ? { speak: { service: speak, voice: "v", name: "V" } } : {}),
      localLanguages: some(0.1),
    },
  };
}

test("the downloads Settings announces before a choice are the ones Engine starts after it, over random choices", () => {
  const random = dice(20261231);
  const helpers = VOICE_HELPERS.map((x) => x.id);
  let started = 0;
  for (let i = 0; i < PAIRS; i++) {
    const [prev, next] = [randomVoice(random), randomVoice(random)];
    const starts = newlyChosenModels({ ...defaultSettings(), voice: { ...defaultSettings().voice, ...next } }, { ...defaultSettings(), voice: { ...defaultSettings().voice, ...prev } });
    const said = newlyNeeded(withKnownServices(prev, SERVICES), withKnownServices(next, SERVICES));
    const from = JSON.stringify({ prev, next });
    expect({ from, ids: [...said, ...(said.length > 0 ? helpers : [])].sort() }).toEqual({ from, ids: starts.sort() });
    started += starts.length > 0 ? 1 : 0;
  }
  expect(started).toBeGreaterThan(PAIRS / 10);
});

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test("the broken-off downloads Settings says go on by themselves are the ones Engine resumes after the choice, over random choices", async () => {
  const random = dice(20270101);
  const home = mkdtempSync(join(tmpdir(), "voice-downloads-"));
  homes.push(home);
  const library = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: home },
    downloader: { download: (_source, signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true })) },
  });
  const models = VOICE_MODELS.filter((m) => m.sizeMb > 0).map((m) => m.id);
  let resumed = 0;
  for (let i = 0; i < PAIRS / 10; i++) {
    const [prev, next] = [randomVoice(random), randomVoice(random)];
    const [before, after] = [prev, next].map((voice) => ({ ...defaultSettings(), voice: { ...defaultSettings().voice, ...voice } })) as [ReturnType<typeof defaultSettings>, ReturnType<typeof defaultSettings>];
    for (const id of models) {
      library.request(id);
      if (random.chance(0.5)) library.choicesChanged([id], []);
      else library.stop(id);
    }
    const said = resumedBy(withKnownServices(next, SERVICES), cutShortIn(library.states()));
    const starts = library.choicesChanged(noLongerChosenModels(after, before), voiceModelsNeeded(after));
    const from = JSON.stringify({ prev, next });
    expect({ from, ids: said.sort() }).toEqual({ from, ids: starts.sort() });
    resumed += starts.length > 0 ? 1 : 0;
  }
  await library.close();
  expect(resumed).toBeGreaterThan(PAIRS / 100);
});
