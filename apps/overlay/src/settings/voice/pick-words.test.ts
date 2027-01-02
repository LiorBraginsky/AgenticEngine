import { afterEach, expect, test } from "bun:test";
import { DEFAULT_STT, hearsAtLast, isKeptLocal, isRetired, recommendedVoice, VOICE_HELPERS, VOICE_LIBRARIES, VOICE_MODELS, voiceMode, type VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../../ui/tooltip/tooltip.test-util.js";
import { LANGUAGE_PACKS } from "../../onboarding/language.js";
import { sampleView } from "../fixtures.test-util.js";
import type { ModelState, VoiceLanguage } from "../types.js";
import type { Callbacks } from "../ui-types.js";
import { neededModels, newlyNeeded, tableLanguages, type VoiceSettings } from "./choices.js";
import { closePages, openVoice, settle } from "./voice-page.test-util.js";

afterEach(closePages);

const HELPERS = [...VOICE_HELPERS, VOICE_LIBRARIES];
type Stage = "stt" | "tts";
const STATES = 240;
const STATES_PER_MAC = 8;
const MORE_LANGUAGES = ["uk", "ja", "de", "sv", "pl"] as const satisfies readonly VoiceLanguage[];
const SERVICES: VoiceServiceView[] = [
  { id: "north", label: "Northwind", hears: true, speaks: true, listsVoices: false, key: "present", connected: true, starter: { id: "v1", name: "Ada", languages: ["en", "pl"] } },
  { id: "south", label: "Southwind", hears: true, speaks: true, listsVoices: false, key: "present", connected: true, starter: { id: "v2", name: "Bruno", languages: ["en"] } },
];
const PAGES = { stt: "listens", tts: "speaks" } as const;
const idsOf = (stage: Stage): string[] => VOICE_MODELS.filter((m) => m.stage === stage).map((m) => m.id);
const modelOf = (id: string) => VOICE_MODELS.find((m) => m.id === id);
const plainLabel = (id: string): string => (modelOf(id)?.label ?? id).replace(/ \(.*/, "");

function dice(seed: number) {
  let a = seed;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const chance = (p: number): boolean => next() < p;
  const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  const some = <T>(of: readonly T[], p: number): T[] => of.filter(() => chance(p));
  return { chance, one, some };
}

function randomVoice(base: VoiceSettings, { chance, one, some }: ReturnType<typeof dice>): VoiceSettings {
  const added = some(MORE_LANGUAGES, 0.4);
  const spoken = chance(0.8) ? ["en" as const, ...added] : added;
  const mode = one(["easy", "manual", "cloud"] as const);
  const voice: VoiceSettings = {
    ...base, enabled: true, mode, stt: one(idsOf("stt")),
    tts: { default: chance(0.3) ? one(idsOf("tts")) : "macos-say", languages: Object.fromEntries(spoken.map((l) => [l, one(idsOf("tts"))])) },
  };
  if (chance(0.4)) voice.listen = Object.fromEntries(some(["en" as const, ...added], 0.5).map((l) => [l, one(idsOf("stt"))]));
  if (mode === "cloud" || chance(0.3)) {
    const local = some(["en" as const, ...added], 0.3);
    voice.cloud = {
      services: ["north", "south"],
      ...(chance(0.6) ? { hear: { service: "north" } } : {}),
      ...(chance(0.6) ? { speak: { service: "north", voice: "v1", name: "Ada" } } : {}),
      ...(local.length > 0 ? { localLanguages: local } : {}),
    };
  }
  return voice;
}

function worksWith(voice: VoiceSettings, stage: Stage, l: VoiceLanguage): string {
  const mode = voiceMode(voice);
  if (stage === "stt") return mode === "cloud" && voice.cloud?.hear !== undefined ? `service ${voice.cloud.hear.service}` : mode === "easy" ? DEFAULT_STT : hearsAtLast(voice, l);
  if (mode === "cloud" && voice.cloud?.speak !== undefined && !isKeptLocal(voice, l)) return `service ${voice.cloud.speak.service}`;
  return mode === "easy" ? recommendedVoice(l) : voice.tts.languages[l] ?? voice.tts.default;
}

function neededBy(voice: VoiceSettings): string[] {
  const { hear, speak } = neededModels(voice, voiceMode(voice));
  return [...hear, ...speak];
}

const sentences = (text: string): string[] => text.split(/(?<=\.) /);
const STARTS = /Engine (will download|has downloaded)/;
const HELPERS_TOO = "Choosing here can also download what Engine needs for voice to work, ";
const sizeWords = (mb: number): string => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`);
const names = (sentence: string, l: VoiceLanguage): boolean => sentence.includes(LANGUAGE_PACKS[l].english) || sentence.includes("hear you");

test("over random states, every language whose hearing or voice a press changes is named before it, none moves to a model that does not know it, and the words tell each download Engine starts", async () => {
  const p = await openVoice({ services: SERVICES, view: { helpers: HELPERS }, states: Object.fromEntries(HELPERS.map((x): [string, ModelState] => [x.id, { state: "missing", bytes: 0 }])) });
  const random = dice(20261231);
  const wrong: string[] = [];
  let presses = 0;
  let downloads = 0;
  let resumptions = 0;
  let here = new Set<string>();
  let onDisk: Record<string, ModelState> = {};
  for (let i = 0; i < STATES; i++) {
    const view = sampleView();
    view.catalog.voiceModels = [...VOICE_MODELS];
    const start = randomVoice(view.settings.voice, random);
    view.settings.voice = start;
    if (i % STATES_PER_MAC === 0) {
      const downloaded = random.some([...VOICE_MODELS.filter((m) => m.sizeMb > 0), ...HELPERS].map((m) => m.id), 0.5);
      here = new Set(["macos-say", ...downloaded]);
      onDisk = {
        ...Object.fromEntries(HELPERS.map((x): [string, ModelState] => [x.id, { state: "missing", bytes: 0 }])),
        ...Object.fromEntries(downloaded.map((id): [string, ModelState] => [id, { state: "installed", bytes: 1e6 }])),
      };
    }
    const cutShort = random.some(VOICE_MODELS.filter((m) => !here.has(m.id) && !neededBy(start).includes(m.id)).map((m) => m.id), 0.5);
    p.set({ ...onDisk, ...Object.fromEntries(cutShort.map((id): [string, ModelState] => [id, { state: "missing", bytes: 0, isCutShort: true }])) });
    p.live.refresh();
    await settle();
    for (const stage of ["stt", "tts"] as const) {
      let saved = view.settings;
      const cb: Pick<Callbacks, "edit"> = {
        edit(change) {
          saved = structuredClone(view.settings);
          change(saved);
        },
      };
      const shown = p.live.show(PAGES[stage], view, view.settings, cb as Callbacks);
      const points = pointsIn(shown.querySelector(".v-before"));
      const lead = [shown.querySelector(".v-mine")?.textContent, ...points.filter((x) => x.title === "You speak").map((x) => x.text)].join(" ");
      const said = sentences(points.filter((x) => x.title !== "You speak").map((x) => x.text).join(" "));
      const inSight = [...shown.querySelectorAll('[data-note="in-sight"]')].map((n) => n.textContent).join(" ");
      for (const x of said) if (/will not hear|Engine will download|has downloaded|you download|drops your older|can also download/.test(x) && !inSight.includes(x)) wrong.push(`only in the tooltip: ${stage} page, "${x}"`);
      const rows = [...shown.querySelectorAll<HTMLElement>('.v-pick [data-item][aria-pressed="false"]:not([aria-disabled])')];
      const fetchedHere = new Set<string>();
      let helpersMost = 0;
      for (const row of rows) {
        presses++;
        const [item, sub] = [row.dataset["item"] ?? "", row.querySelector(".ds-press-sub")?.textContent ?? ""];
        row.click();
        const context = `${stage} page, press ${item}, said "${said.join(" ")}", from ${JSON.stringify(start)}`;
        const newly = newlyNeeded(start, saved.voice).filter((id) => here.has(id) || !isRetired(id));
        const resumed = neededBy(saved.voice).filter((id) => cutShort.includes(id) && !isRetired(id));
        resumptions += resumed.some((id) => !newly.includes(id)) ? 1 : 0;
        const helpers = newly.length > 0 || (stage === "stt" && item.startsWith("service ")) ? HELPERS : resumed.length > 0 ? [VOICE_LIBRARIES] : [];
        const helpersMb = helpers.filter((x) => !here.has(x.id)).reduce((mb, x) => mb + x.sizeMb, 0);
        const fetched = [...new Set([...newly.filter((id) => id !== "macos-say"), ...resumed, ...helpers.map((x) => x.id)])].filter((id) => !here.has(id));
        const older = new Set([start.stt, ...Object.values(start.listen ?? {})]);
        for (const id of fetched) {
          fetchedHere.add(id);
          const model = modelOf(id);
          if (model === undefined) {
            helpersMost = Math.max(helpersMost, helpersMb);
            if (!said.some((x) => x.startsWith(HELPERS_TOO))) wrong.push(`helper ${id} not told: ${context}`);
            continue;
          }
          downloads++;
          if (stage === "tts" && model.stage === "stt" && !older.has(id)) wrong.push(`Speaks fetches ${id}, which nobody chose: ${context}`);
          if (!said.some((x) => x.includes(plainLabel(id)) && STARTS.test(x) && x.includes(sizeWords(model.sizeMb)))) wrong.push(`download of ${id} not told: ${context}`);
        }
        for (const job of ["stt", "tts"] as const) {
          for (const l of tableLanguages(start)) {
            const [was, now] = [worksWith(start, job, l), worksWith(saved.voice, job, l)];
            const isService = now.startsWith("service ");
            const fail = (why: string): void => { wrong.push(`${why}: ${job} ${l} ${was} -> ${now}, ${context}`); };
            if (!isService && (job === stage || was !== now) && modelOf(now)?.languages.includes(l) !== true) fail("does not know it");
            const isPressed = job === stage && (isService ? item.startsWith(now) : item === `voice ${now}`);
            const isUnheard = job === "stt" && stage === "stt" && !isService && !here.has(now);
            if (was === now && !isUnheard) continue;
            const isNamed = isPressed
              ? names(lead, l) && !sentences(sub).some((x) => x.endsWith("not listed") && names(x, l) && !isService)
              : said.some((x) => names(x, l) && x.includes(plainLabel(now)) && (here.has(now) || (job === "stt" ? x.includes("will not hear") : (isRetired(now) ? /no longer offered/ : /once (you download it|Engine has downloaded it)/).test(x))));
            if (!isNamed) fail("not named");
          }
        }
      }
      await settle();
      if (helpersMost > 0 && !said.includes(`${HELPERS_TOO}${sizeWords(helpersMost)}.`)) wrong.push(`helpers are ${helpersMost} MB: ${stage} page, said "${said.join(" ")}", from ${JSON.stringify(start)}`);
      for (const x of said.filter((w) => STARTS.test(w))) {
        if (!VOICE_MODELS.some((m) => fetchedHere.has(m.id) && x.includes(plainLabel(m.id)))) wrong.push(`no press starts it: ${stage} page, said "${x}", from ${JSON.stringify(start)}`);
      }
    }
  }
  expect(presses).toBeGreaterThan(STATES * 2);
  expect(downloads).toBeGreaterThan(0);
  expect(resumptions).toBeGreaterThan(0);
  expect(wrong.slice(0, 3)).toEqual([]);
}, 30_000);
