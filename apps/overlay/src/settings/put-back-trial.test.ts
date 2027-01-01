import { addedLanguages, addLanguage, isKeptLocal, listensWith, recommendedVoice, VOICE_MODELS, voiceMode } from "@agentic/contracts";
import { expect, test } from "bun:test";
import { pressJob, sawOff, seeView, type Earlier } from "./job-switch.js";
import { forTasks, myModels, pausing, rememberWith, restsInUse, talkWith, type Edit } from "./my-models.js";
import { PARTS, rememberingNow, same, serviceNow, thinkingNow, touchedBy, type Known } from "./one-key.js";
import { modelsView, NORTH, service, viewWith } from "./one-key.test-util.js";
import { aboutBack, wayBack, withStep, type Step } from "./put-back.js";
import { isSpokenByService, modelHere, removeLanguage, speakHere, tableLanguages } from "./voice/choices.js";
import { useModel, useService } from "./voice/pick.js";
import type { EngineSettings, SettingsView } from "./types.js";

const SOUTH = "model:south";
const SOUTHERN = service({ id: "south", label: "Southwind", keyProvider: SOUTH, starter: { id: "s1", name: "Sol", languages: ["en"] } });
const TRIALS = 1000;
const LOCAL = VOICE_MODELS.filter((m) => ["kokoro-en", "holos-uk", "pokka", "parakeet-tdt-0.6b-v3"].includes(m.id) || m.id === "qwen3-tts-ru");
const LANGUAGES = ["en", "uk", "pl", "de"] as const;

function dice(seed: number): (sides: number) => number {
  let state = seed + 1;
  return (sides) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % sides;
  };
}

const pick = <T>(roll: (n: number) => number, from: readonly T[]): T => from[roll(from.length)]!;

function startView(roll: (n: number) => number): SettingsView {
  const mode = pick(roll, ["easy", "easy", "manual", "cloud", undefined] as const);
  const tables = pick(roll, [{ en: "pokka", uk: "pokka" }, { en: "kokoro-en", uk: "holos-uk" }, { en: "pokka", uk: "holos-uk" }, { uk: "pokka", de: "pokka" }]);
  const stt = pick(roll, [viewWith().settings.voice.stt, "parakeet-tdt-0.6b-v3"]);
  const older = { services: ["south"], ...(roll(2) === 0 ? { hear: { service: "south" } } : {}), ...(roll(2) === 0 ? { speak: { service: "south", voice: "s1", name: "Sol" } } : {}) };
  const brain = pick(roll, [null, "south:big"]);
  const view = viewWith({ stt, tts: { default: "macos-say", languages: tables }, ...(mode === "cloud" || roll(3) === 0 ? { cloud: older } : {}) }, {
    models: { brain, fast: brain, memory: pick(roll, [null, null, "south:big"]) },
    ...(roll(2) === 0 ? {} : { myModels: [{ ref: "south:big", name: "South Big" }] }),
  });
  if (mode === undefined) delete view.settings.voice.mode;
  else view.settings.voice.mode = mode;
  view.catalog.providers.push({ vendor: "south", label: "Southwind", name: "Southwind", connection: "api-key", keyProvider: SOUTH, suggestedModels: ["big"], modelNames: { big: "South Big" } });
  view.status.keys.push({ name: "SOUTH", label: "Southwind", provider: SOUTH, setCommand: "", state: "present" });
  return view;
}

function laterEdit(roll: (n: number) => number, { view }: Known): Edit {
  const language = pick(roll, LANGUAGES);
  const isSouthUp = view.status.keys.find((k) => k.provider === SOUTH)?.state === "present";
  const voiceEdit = (edit: (voice: EngineSettings["voice"]) => void): Edit => (next) => { edit(next.voice); return undefined; };
  return pick<Edit>(roll, [
    voiceEdit((v) => useModel(v, pick(roll, LOCAL))),
    voiceEdit((v) => useModel(v, pick(roll, LOCAL))),
    voiceEdit((v) => { if (isSouthUp) useService(v, "south", roll(2) === 0 ? undefined : { voice: "s1", name: "Sol" }); }),
    voiceEdit((v) => { v.mode ??= voiceMode(v); if (addedLanguages(v).includes(language)) { if (language !== "en") removeLanguage(v, language); } else addLanguage(v, language); }),
    voiceEdit((v) => { v.mode = pick(roll, ["easy", "manual", "cloud"] as const); }),
    (next, latest) => { const model = pick(roll, myModels(latest)); return talkWith(next, latest, model); },
    (next, latest) => { rememberWith(next, latest, pick(roll, [null, ...myModels(latest).map((m) => m.ref)])); return undefined; },
    (next, latest) => forTasks(pick(roll, myModels(latest)), false)(next, latest),
    (next, latest) => pausing(pick(roll, myModels(latest)), true)(next, latest),
  ]);
}

const doers = (k: Known, settings = k.view.settings): string[] => {
  const view = { ...k.view, settings };
  return PARTS.map((p) => (p === "thinks" ? thinkingNow(view) : p === "remembers" ? rememberingNow(view) : serviceNow(settings.voice, k.services, p)?.id) ?? "");
};
const heardIn = ({ voice }: EngineSettings): Map<string, string> => new Map(tableLanguages(voice).map((l) => [l, isSpokenByService(voice, l) ? "service" : modelHere(voice, "tts", l)]));

function fieldsOf(view: SettingsView, s: EngineSettings): Map<string, unknown> {
  const { voice, models } = s;
  return new Map<string, unknown>([
    ["agent", s.agent], ["brain", models.brain], ["fast", models.fast], ["memory", models.memory], ["mode", voice.mode], ["hear", voice.cloud?.hear], ["speak", voice.cloud?.speak],
    ...["north", "south"].map((id): [string, unknown] => [`service ${id}`, voice.cloud?.services.includes(id) === true]),
    ...myModels({ ...view, settings: s }).map((m): [string, unknown] => [`model ${m.ref}`, m]),
    ...LANGUAGES.flatMap((l): [string, unknown][] => [
      [`voice ${l}`, voice.tts.languages[l]], [`local ${l}`, isKeptLocal(voice, l)], [`ear ${l}`, addedLanguages(voice).includes(l) ? listensWith(voice, l) : undefined],
    ]),
  ]);
}

const MAY_STAY = /^(mode|hear|speak|agent|brain|fast|memory|service |model )/;

test("after any presses here and any changes on other pages, Put back returns each field only this page changed, keeps every later one, and says what it can't", () => {
  const seen = { ways: 0, kept: 0, refused: 0, older: 0, whole: 0 };
  for (let seed = 0; seed < TRIALS; seed++) {
    const roll = dice(seed * 7919);
    let k: Known = { view: startView(roll), services: [service(), SOUTHERN], models: modelsView() };
    let steps: Step[] = [];
    const earlier: Earlier = {};
    const owned = new Map<string, { had: unknown; got: unknown }>();
    const later = new Set<string>();
    const look = (): void => {
      const now = fieldsOf(k.view, k.view.settings);
      for (const f of new Set([...now.keys(), ...owned.keys()])) {
        const own = owned.get(f);
        if (own !== undefined && !same(own.got, now.get(f))) {
          owned.delete(f);
          later.add(f);
        }
      }
      const last = steps.at(-1);
      if (last === undefined) return;
      const then = fieldsOf(k.view, last.after);
      for (const f of new Set([...now.keys(), ...then.keys()])) if (!same(now.get(f), then.get(f))) later.add(f);
    };
    const save = (next: EngineSettings): void => {
      const was = k.view;
      k = { ...k, view: { ...was, settings: next } };
      seeView(earlier, was, k.view);
    };
    for (let turn = 2 + roll(6); turn > 0; turn--) {
      const before = k.view.settings;
      const next = structuredClone(before);
      if (steps.length > 0 && roll(2) === 0) {
        if (roll(6) === 0) k = { ...k, services: [service(), { ...SOUTHERN, key: "missing" }], view: { ...k.view, status: { ...k.view.status, keys: k.view.status.keys.map((x) => (x.provider === SOUTH ? { ...x, state: "missing" as const } : x)) } } };
        else if (laterEdit(roll, k)(next, k.view) === undefined) save(next);
        continue;
      }
      const part = pick(roll, PARTS);
      const isOn = (part === "listens" || part === "speaks" ? serviceNow(before.voice, k.services, part)?.id === "north" : (part === "thinks" ? thinkingNow(k.view) : rememberingNow(k.view))?.startsWith("north") === true);
      if (isOn && part === "speaks" && roll(2) === 0) speakHere(next.voice, "uk", pick(roll, [null, "holos-uk", "pokka"]));
      else if (pressJob(next, k, NORTH, { part, on: !isOn }, { earlier, last: undefined, troubleOf: () => undefined }) !== undefined) continue;
      look();
      const [was, is] = [fieldsOf(k.view, before), fieldsOf(k.view, next)];
      steps = withStep(steps, before, touchedBy(before, next));
      if (steps.length === 1) {
        owned.clear();
        later.clear();
      }
      for (const f of new Set([...was.keys(), ...is.keys()])) if (owned.has(f) || !same(was.get(f), is.get(f))) owned.set(f, { had: owned.has(f) ? owned.get(f)!.had : was.get(f), got: is.get(f) });
      save(next);
      if (!isOn) continue;
      sawOff(earlier, k.view, part, before);
    }
    look();
    const now = k.view.settings;
    const way = wayBack(k, steps, () => undefined);
    const after = way?.next ?? now;
    const [is, got] = [fieldsOf(k.view, now), fieldsOf(k.view, after)];
    const wrong = [...new Set([...is.keys(), ...got.keys()])].filter((f) => !same(got.get(f), owned.has(f) ? owned.get(f)!.had : is.get(f)));
    const at = `seed ${seed}`;
    expect([at, wrong.filter((f) => !owned.has(f) || !(MAY_STAY.test(f) || (f.startsWith("local") && later.has(f.replace("local", "voice")))))]).toEqual([at, []]);
    expect([at, restsInUse(k.view, after)]).toEqual([at, false]);

    const isSouthUp = k.services[1]!.key === "present";
    const had = steps.length === 0 ? [] : steps.map((s) => doers(k, s.before));
    const isFollowing = after.models.memory === null && (now.models.memory === null || doers(k, after)[0] !== doers(k)[0]);
    const gained = doers(k, after).flatMap((id, i) => (id === doers(k)[i] || (i === 3 && isFollowing) ? [] : [{ id, i }]));
    expect([at, gained.filter(({ id, i }) => (id !== "" && !had.some((d) => d[i] === id)) || (id.startsWith("south") && !isSouthUp))]).toEqual([at, []]);

    const isPicked = (f: string): boolean => later.has(f) && !owned.has(f);
    const isEasyPicked = later.has("mode") && voiceMode(after.voice) === "easy";
    const lost = isEasyPicked ? [] : tableLanguages(now.voice).filter((l) => {
      const model = heardIn(now).get(l);
      return (isPicked(`voice ${l}`) || isPicked(`local ${l}`)) && model !== "service" && model !== recommendedVoice(l) && heardIn(after).get(l) !== model;
    });
    expect([at, lost]).toEqual([at, []]);
    if (way === undefined) continue;
    const { notes, short, facts } = aboutBack(k, way);
    expect([at, wrong.length === 0 || notes.length > 0, short !== "", facts.length > 0]).toEqual([at, true, true, true]);
    const again = wayBack({ ...k, view: { ...k.view, settings: after } }, withStep(steps, now, touchedBy(now, after)), () => undefined);
    expect([at, again === undefined ? [] : touchedBy(after, again.next)]).toEqual([at, []]);
    seen.ways++;
    if (way.isSetupKept) seen.kept++;
    if (way.stays.some((s) => s.why !== undefined)) seen.refused++;
    if (way.older.length > 0) seen.older++;
    if (way.isWhole) seen.whole++;
  }
  expect(Object.values(seen).every((n) => n > 0) ? "every case came up" : seen).toBe("every case came up");
});
