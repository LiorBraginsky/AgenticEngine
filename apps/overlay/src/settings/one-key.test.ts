import { expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { easyNote, jobRows, saidAfter, type JobRow } from "./job-rows.js";
import { giveBack, movesOf, pressJob, sawOff, seeView, takenBack, thinksInstead, type Change, type Context, type JobPress } from "./job-switch.js";
import { consentFor, doerOf, followsThinking, isAsApplied, missingNow, offerFor, PARTS, putBack, touchedBy, type Known, type Offer, type Part } from "./one-key.js";
import { BIG, EARS_ONLY, LARK, modelsView, NORTH, service, TALKING, uses, viewWith } from "./one-key.test-util.js";
import type { EngineSettings, SettingsView } from "./types.js";
import { speakHere } from "./voice/choices.js";

const [OTHER = ""] = TALKING.split(":");
const known = (view: SettingsView, services: VoiceServiceView[] = [service()], states = {}): Known => ({ view, services, models: modelsView(states) });
const offerOf = (k: Known): Offer => {
  const offer = offerFor(k, NORTH);
  if (offer === undefined) throw new Error("no offer");
  return offer;
};
const NEW: Context = { earlier: {}, last: undefined, troubleOf: () => undefined };
function pressed(k: Known, press: JobPress, context: Context = NEW): EngineSettings {
  const next = structuredClone(k.view.settings);
  expect(pressJob(next, k, NORTH, press, context)).toBeUndefined();
  return next;
}
const turnOn = (k: Known, ...parts: Part[]): Known => parts.reduce((at, part) => ({ ...at, view: { ...at.view, settings: pressed(at, { part, on: true }) } }), k);
const rows = (k: Known, context: Context = NEW): JobRow[] => jobRows(k, offerOf(k), PARTS, (press) => {
  const next = structuredClone(k.view.settings);
  return pressJob(next, k, NORTH, press, context) === undefined ? next : undefined;
});
const row = (k: Known, id: string, context?: Context): JobRow | undefined => rows(k, context).find((r) => r.id === id);
const told = (k: Known, id: string, context?: Context): string => (row(k, id, context)?.facts ?? []).map((f) => f.text).join(" ");

function windowOf(start: Known) {
  let k = start;
  const context: Context = { earlier: {}, last: undefined, troubleOf: () => undefined };
  const see = (settings: EngineSettings): void => {
    const view = { ...k.view, settings };
    seeView(context.earlier, k.view, view);
    k = { ...k, view };
  };
  return {
    context, see,
    k: () => k,
    press(part: Part, on: boolean): EngineSettings {
      const before = k.view.settings;
      const next = pressed(k, { part, on }, context);
      see(next);
      context.last = { press: { part, on }, touched: touchedBy(before, next) };
      return next;
    },
  };
}

test("an offer needs a present key that both a talking model and a voice service use", () => {
  const view = viewWith();
  expect(offerFor(known(view), NORTH)?.model).toEqual({ ref: BIG, name: "North Big" });
  expect(offerFor(known(view), OTHER)).toBeUndefined();
  expect(offerFor(known(view, []), NORTH)).toBeUndefined();
  expect(offerFor(known(view, [service({ hears: false, speaks: false })]), NORTH)).toBeUndefined();
  for (const state of ["missing", "denied", "unavailable"] as const) {
    const without = viewWith();
    without.status.keys = without.status.keys.map((k) => ({ ...k, state }));
    expect(offerFor(known(without), NORTH)).toBeUndefined();
  }
});

test("a model of the service that is already in My models is offered before the first suggested one", () => {
  const view = viewWith({}, { myModels: [{ ref: TALKING, name: "Sonnet" }, { ref: "north:small", name: "Mine" }] });
  expect(offerOf(known(view)).model).toEqual({ ref: "north:small", name: "Mine" });
});

test("an offer names the further parts the key can do, and none of them once it does them", () => {
  const k = known(viewWith());
  const further = (at: Known): string[] => [...offerOf(at).can].filter((p) => p !== "remembers");
  expect(further(k)).toStrictEqual(["thinks", "listens", "speaks"]);
  expect(further(known(viewWith(), [EARS_ONLY]))).toStrictEqual(["thinks", "listens"]);
  const after = turnOn(k, "thinks", "listens", "speaks");
  expect(further(after)).toStrictEqual([]);
  expect(uses(offerOf(after))).toEqual(["thinks", "listens", "speaks", "remembers"]);
});

test("switching on thinking, hearing and speaking leaves the voice switch, tasks and the rest alone", () => {
  const k = known(viewWith({ enabled: false, speed: "fast", speakers: { pokka: "uk" } }, { limits: undefined }));
  const next = turnOn(k, "thinks", "listens", "speaks").view.settings;
  const { models, voice, myModels } = next;
  expect(models).toEqual({ brain: BIG, fast: BIG, memory: null });
  expect(myModels?.map((m) => m.ref)).toEqual([TALKING, BIG]);
  expect(voice).toEqual({ ...k.view.settings.voice, mode: "cloud", cloud: { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } } });
  const { settings } = k.view;
  for (const key of ["memory", "proactivity", "presence", "hotkeys", "endpoints"] as const) expect(next[key]).toEqual(settings[key]);
});

test("memory follows the model that thinks, on and off, unless the person picked a model for it", () => {
  const k = known(viewWith());
  expect(pressed(k, { part: "thinks", on: true }).models.memory).toBeNull();
  expect(pressed(k, { part: "remembers", on: true }).models).toMatchObject({ brain: null, memory: BIG });
  expect(pressed(k, { part: "listens", on: true }).models).toEqual({ brain: null, fast: null, memory: null });
  const own = viewWith({}, { models: { brain: null, fast: null, memory: `${OTHER}:small` } });
  expect(pressed(known(own), { part: "thinks", on: true }).models.memory).toBe(`${OTHER}:small`);
  const ours = known(viewWith({}, { models: { brain: BIG, fast: BIG, memory: null }, myModels: [{ ref: TALKING, name: "Sonnet" }, { ref: BIG, name: "North Big" }] }));
  const off = pressed(ours, { part: "thinks", on: false });
  expect(off.models).toEqual({ brain: null, fast: null, memory: null });
  const saidOff = (settings: EngineSettings): string => {
    const after = { ...ours, view: { ...ours.view, settings } };
    return saidAfter(after, offerOf(after), "thinks", false);
  };
  expect(saidOff(off)).toBe("Sonnet thinks and remembers now.");
  expect(saidOff({ ...off, models: { ...off.models, memory: BIG } })).toBe("Sonnet thinks now. Northwind still remembers.");
});

test("a service that is left takes memory along with Thinks, not back to a model that remembered long ago", () => {
  const mine = [{ ref: TALKING, name: "Sonnet" }, { ref: `${OTHER}:small`, name: "Small" }, { ref: BIG, name: "North Big" }];
  const k = known(viewWith({}, { models: { brain: BIG, fast: BIG, memory: null }, myModels: mine }));
  const longAgo = structuredClone(k.view.settings);
  longAgo.models.memory = `${OTHER}:small`;
  const next = structuredClone(k.view.settings);
  giveBack(next, k, NORTH, ["thinks", "remembers"], { ...NEW, earlier: { remembers: [longAgo] } });
  expect(next.models).toEqual({ brain: null, fast: null, memory: null });
});

test("with no model that talked before, memory follows the first one, and the row has no switch then", () => {
  const after = turnOn(known(viewWith({}, { agent: "mock" })), "thinks");
  expect(after.view.settings.models).toEqual({ brain: BIG, fast: BIG, memory: null });
  expect(row(after, "remembers")).toMatchObject({ isUsed: true, short: "Follows the model that thinks" });
  expect(row(after, "remembers")).not.toHaveProperty("isOn");
  expect(saidAfter(after, offerOf(after), "thinks", true)).toBe("Northwind thinks and remembers now.");
});

test("a cloud voice saved long ago does not wake up, and the page says beforehand that it is dropped", () => {
  const cloud = { services: ["north", "lark"], hear: { service: "lark" }, speak: { service: "lark", voice: "l1", name: "Lina" } };
  const k = known(viewWith({ cloud }), [service(), LARK]);
  expect(pressed(k, { part: "listens", on: true }).voice.cloud).toEqual({ services: ["north", "lark"], hear: { service: "north" } });
  expect(pressed(k, { part: "speaks", on: true }).voice.cloud).toEqual({ services: ["north", "lark"], speak: { service: "north", voice: "v1", name: "Ada" } });
  expect([row(k, "listens")?.note, row(k, "speaks")?.note]).toEqual(["Listens drops your older choice for Speaks, Lina from Larkspur.", "Speaks drops your older choice for Listens, Larkspur."]);
  expect(row(turnOn(k, "listens"), "speaks")?.note).toBeUndefined();
});

test("another cloud service keeps the job whose switch nobody pressed", () => {
  const speak = { service: "lark", voice: "l7", name: "Lena" };
  const view = viewWith({ mode: "cloud", cloud: { services: ["lark"], speak } });
  for (const services of [[EARS_ONLY, LARK], [service(), LARK]]) {
    expect(pressed(known(view, services), { part: "listens", on: true }).voice.cloud).toEqual({ services: ["lark", "north"], hear: { service: "north" }, speak });
  }
});

test("switching on only the model that thinks changes nothing about the voice", () => {
  const k = known(viewWith({ stt: "parakeet-tdt-0.6b-v3" }));
  expect(pressed(k, { part: "thinks", on: true }).voice).toEqual(k.view.settings.voice);
});

test("a part the service lacks has no switch, says who does it, and stays with it", () => {
  const k = known(viewWith({ mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }), [EARS_ONLY]);
  expect(row(k, "speaks")).toMatchObject({ short: "Can't speak", isUsed: false, aside: "Kokoro and HolosTTS" });
  expect(row(k, "speaks")).not.toHaveProperty("isOn");
  expect(pressed(k, { part: "listens", on: true }).voice.tts).toEqual(k.view.settings.voice.tts);
});

test("leaving Easy keeps the other job with the model Easy used, and says that Manual gets it too", () => {
  const k = known(viewWith({ stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }));
  expect(pressed(k, { part: "speaks", on: true }).voice.stt).toBe("whisper-large-v3-turbo");
  expect(pressed(k, { part: "listens", on: true }).voice.tts.languages).toEqual({ en: "pokka", uk: "pokka" });
  expect(told(k, "listens")).toBe("Northwind instead of Whisper large-v3-turbo on this Mac. Voice setup moves from Easy to Cloud. In Voice, Manual will use Pokka too.");
  expect(easyNote(k, rows(k))).toBe("Listens and Speaks turn Easy off");
  expect(easyNote(known(viewWith({ mode: "manual" })), rows(k))).toBe("");
});

test("a part switched on keeps the models a person picked in Manual for the other one", () => {
  const k = known(viewWith({ mode: "manual", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }));
  expect(pressed(k, { part: "speaks", on: true }).voice.stt).toBe("parakeet-tdt-0.6b-v3");
  expect(pressed(k, { part: "listens", on: true }).voice.tts).toEqual(k.view.settings.voice.tts);
});

test("a language the service does not list is named before the press, and then has its own row with a list", () => {
  const k = known(viewWith({ tts: { default: "macos-say", languages: { en: "pokka", uk: "macos-say", pl: "macos-say" } } }));
  expect(row(k, "speaks")?.short).toBe("Sends answers. Ukrainian not listed");
  const on = turnOn(k, "speaks");
  expect(rows(on).map((r) => r.id)).toEqual(["thinks", "listens", "speaks", "remembers", "uk"]);
  expect(row(on, "uk")).toMatchObject({ title: "Speaks Ukrainian", short: "Not listed. Its voice speaks it", pick: { value: "service" } });
  expect(row(on, "uk")?.pick?.options.slice(0, 3).map((o) => o.value)).toEqual(["service", "here pokka", "here holos-uk"]);
  speakHere(on.view.settings.voice, "uk", "holos-uk");
  expect(row(on, "uk")).toMatchObject({ short: "Not listed. This speaks it", pick: { value: "here holos-uk" } });
});

test("a language already kept on this Mac stays there when Speaks goes on, also when the service lists it", () => {
  const cloud = { services: [], localLanguages: ["uk", "pl"] as ("uk" | "pl")[] };
  const k = known(viewWith({ mode: "manual", tts: { default: "macos-say", languages: { en: "pokka", uk: "holos-uk", pl: "pokka" } }, cloud }));
  const on = turnOn(k, "speaks");
  expect(on.view.settings.voice).toMatchObject({ tts: { languages: { uk: "holos-uk", pl: "pokka" } }, cloud: { localLanguages: ["uk", "pl"] } });
  expect([row(on, "uk")?.short, row(on, "pl")?.short]).toEqual(["Not listed. This speaks it", "This speaks it"]);
});

test("switched off right after on, a job and all it moved are as before, Easy and older picks of Manual included", () => {
  for (const part of PARTS) {
    const start = viewWith({ stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } });
    const w = windowOf(known(start));
    w.press(part, true);
    w.press(part, false);
    expect(JSON.parse(JSON.stringify(w.k().view.settings))).toEqual(JSON.parse(JSON.stringify(start.settings)));
  }
});

test("switched off later, each job goes back to what did it before, and with no service left the voice setup does too", () => {
  const w = windowOf(known(viewWith()));
  w.press("listens", true);
  w.press("speaks", true);
  expect(w.press("listens", false).voice).toMatchObject({ mode: "cloud", stt: "whisper-large-v3-turbo", cloud: { services: ["north"], speak: { service: "north" } } });
  expect(w.press("speaks", false).voice).toMatchObject({ mode: "easy", cloud: { services: ["north"] } });
  const speak = { service: "lark", voice: "l7", name: "Lena" };
  const cloud = windowOf(known(viewWith({ mode: "cloud", cloud: { services: ["lark"], hear: { service: "lark" }, speak } }), [service(), { ...LARK, connected: true }]));
  cloud.press("speaks", true);
  cloud.press("listens", true);
  expect(cloud.press("speaks", false).voice.cloud).toEqual({ services: ["lark", "north"], hear: { service: "north" }, speak });
});

test("a window that does not know what did the job before gives it to the models of Manual on this Mac", () => {
  const cloud = { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } };
  const k = known(viewWith({ mode: "cloud", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } }, cloud }));
  expect(pressed(k, { part: "listens", on: false }).voice).toEqual({ ...k.view.settings.voice, cloud: { services: ["north"], speak: cloud.speak } });
  expect(pressed(k, { part: "speaks", on: false }).voice).toEqual({ ...k.view.settings.voice, cloud: { services: ["north"], hear: cloud.hear } });
});

test("a service that lost its key meanwhile does not get its job back: this Mac does it", () => {
  const lark = { ...LARK, connected: true };
  const start = known(viewWith({ mode: "cloud", cloud: { services: ["lark"], hear: { service: "lark" } } }), [service(), lark]);
  const w = windowOf(start);
  w.press("listens", true);
  const now = { ...w.k(), services: [service(), { ...lark, key: "missing" as const }] };
  expect(row(now, "listens", w.context)?.aside).toBe("If off, Whisper large-v3-turbo listens");
  expect(pressed(now, { part: "listens", on: false }, w.context).voice.cloud).toEqual({ services: ["lark", "north"] });
});

test("Thinks goes back to the model before, else to another of My models that can answer, else nowhere", () => {
  const mine = [{ ref: TALKING, name: "Sonnet" }, { ref: `${OTHER}:small`, name: "Small" }, { ref: BIG, name: "North Big" }];
  const w = windowOf(known(viewWith({}, { models: { brain: `${OTHER}:small`, fast: null, memory: null }, myModels: mine })));
  w.press("thinks", true);
  w.press("listens", true);
  expect(row(w.k(), "thinks", w.context)?.aside).toBe("If off, Small thinks");
  expect(w.press("thinks", false).models).toMatchObject({ brain: `${OTHER}:small`, memory: null });
  const k = known(viewWith({}, { models: { brain: BIG, fast: BIG, memory: null }, myModels: mine }));
  expect(thinksInstead(k.view, NORTH, NEW)?.ref).toBe(TALKING);
  for (const spoil of [{ troubleOf: () => "key_refused" as const }, { troubleOf: () => "no_credit" as const }]) expect(thinksInstead(k.view, NORTH, { ...NEW, ...spoil })).toBeUndefined();
  for (const state of ["missing", "denied", "unavailable"] as const) {
    const view = { ...k.view, status: { ...k.view.status, keys: k.view.status.keys.map((key) => (key.provider === NORTH ? key : { ...key, state })) } };
    const next = structuredClone(view.settings);
    expect(pressJob(next, { ...k, view }, NORTH, { part: "thinks", on: false }, NEW)).toContain("No other model can answer you");
    expect(next).toEqual(view.settings);
    expect(row({ ...k, view }, "thinks")).toMatchObject({ isOn: true, aside: "If off, choose another model" });
  }
});

test("a plan that is not signed in never gets Thinks, also when it stands before a model that works", () => {
  const view = viewWith({}, { models: { brain: BIG, fast: BIG, memory: null }, myModels: [{ ref: "plan:one", name: "Plan One" }, { ref: TALKING, name: "Sonnet" }] });
  view.catalog.providers.push({ vendor: "plan", label: "Plan", connection: "sign-in", suggestedModels: ["one"], comingSoon: true });
  expect(thinksInstead(view, NORTH, NEW)?.ref).toBe(TALKING);
  view.catalog.providers.at(-1)!.comingSoon = false;
  expect(thinksInstead(view, NORTH, NEW)?.ref).toBe("plan:one");
});

test("put back by the switch never ends with a model that can't answer, even right after the press", () => {
  const w = windowOf(known(viewWith({}, { myModels: [{ ref: TALKING, name: "Sonnet" }] })));
  w.press("thinks", true);
  const view = { ...w.k().view, status: { ...w.k().view.status, keys: w.k().view.status.keys.map((key) => (key.provider === NORTH ? key : { ...key, state: "missing" as const })) } };
  expect(row({ ...w.k(), view }, "thinks", w.context)?.aside).toBe("If off, choose another model");
});

test("Remembers goes to Same as talking, or to what remembered before when the service thinks by now", () => {
  const ours = known(viewWith({}, { models: { brain: null, fast: null, memory: BIG } }));
  expect(pressed(ours, { part: "remembers", on: false }).models.memory).toBeNull();
  const w = windowOf(known(viewWith()));
  w.press("remembers", true);
  w.press("thinks", true);
  expect(w.press("remembers", false).models).toMatchObject({ brain: BIG, memory: TALKING });
  const both = known(viewWith({}, { models: { brain: BIG, fast: BIG, memory: BIG } }));
  expect([row(both, "remembers")?.aside, told(both, "remembers")]).toStrictEqual([undefined, "North Big. Choose another model in Memory."]);
});

test("with another model at hand Remembers of a service that thinks turns off and on again by its own switch", () => {
  const mine = [{ ref: BIG, name: "North Big" }, { ref: TALKING, name: "Sonnet" }];
  const w = windowOf(known(viewWith({}, { models: { brain: BIG, fast: BIG, memory: BIG }, myModels: mine })));
  const before = structuredClone(w.k().view.settings.models);
  expect(row(w.k(), "remembers", w.context)).toMatchObject({ isOn: true, aside: "If off, Sonnet remembers" });
  expect(w.press("remembers", false).models).toMatchObject({ brain: BIG, memory: TALKING });
  expect(row(w.k(), "remembers", w.context)).toMatchObject({ isOn: false });
  expect(w.press("remembers", true).models).toEqual(before);
});

test("a download a press starts stands in the row before it, with its size, on and off", () => {
  const gone = { state: "missing" as const, bytes: 0 };
  const helper = known(viewWith({ mode: "manual" }), [service()], { "ear-helper": gone });
  expect([row(helper, "listens")?.short, told(helper, "listens")]).toEqual(["Sends voice. 10 MB to download", "Northwind instead of Whisper large-v3-turbo on this Mac. Engine will download 10 MB, and Engine will not hear you until then. Voice setup moves from Manual to Cloud."]);
  const states = { "whisper-large-v3-turbo": gone, pokka: gone };
  const on = known(turnOn(known(viewWith()), "listens", "speaks").view, [service()], states);
  expect([row(on, "listens")?.short, row(on, "speaks")?.short]).toEqual(["Sends voice. Off downloads 1.6 GB", "Sends answers. Off downloads 497 MB"]);
  expect(told(on, "listens")).toContain("Engine will download 1.6 GB, and Engine will not hear you until then.");
  const cannot = { ...on, models: { ...on.models!, canDownload: false } };
  expect(told(cannot, "listens")).toContain("1.6 GB is not on this Mac. Until you download it, Engine will not hear you.");
});

test("before the first key the page names what goes out, and that nothing changes until the press", () => {
  const k = known(viewWith({ enabled: false }));
  const { sent, facts, terms } = consentFor(k, offerOf(k), ["thinks"]);
  expect([sent, ...facts.map((f) => f.text)].join(" ")).toBe("Your messages will go to Northwind. Any cost goes to your key. With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer, even with Remembers off. Rituals use the model that thinks, and tasks can too, so what they read goes there. Nothing changes until you press the button.");
  expect(terms).toEqual([{ label: "Northwind", text: "Northwind keeps recordings for 9 days.", at: "https://north.invalid/data" }]);
  const both = consentFor(known(viewWith()), offerOf(k), ["thinks", "remembers"]);
  expect(both.sent).toBe("Your messages and the talks and facts Engine remembers will go to Northwind. Any cost goes to your key.");
  expect(both.facts.map((f) => f.text)).toContain("While Engine listens, words it hears from other people or a TV can go there as text too.");
});

test("the notice after a press says what does the job, and that it waits while Voice is off", () => {
  const after = turnOn(known(viewWith({ enabled: false })), "thinks", "listens");
  expect([saidAfter(after, offerOf(after), "thinks", true), saidAfter(after, offerOf(after), "listens", true)]).toEqual(["Northwind thinks and remembers now.", "Northwind listens when Voice is on."]);
  after.view.settings.voice.mode = "easy";
  expect(uses(offerOf(after))).toEqual(["thinks", "remembers"]);
});

test("a model that is forced from outside has no switch, and the row says why", () => {
  const view = viewWith();
  view.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  const k = known(view);
  expect(row(k, "thinks")).toMatchObject({ short: "An environment variable decides this", facts: [{ title: "Why", text: "AGENTIC_MODEL_BRAIN is set on this Mac, so it decides which model answers." }] });
  expect(row(k, "thinks")).not.toHaveProperty("isOn");
});

test("Remembers moves to the service for real when a variable decides which other model thinks", () => {
  const view = viewWith({}, { models: { brain: BIG, fast: BIG, memory: null }, myModels: [{ ref: BIG, name: "North Big" }, { ref: TALKING, name: "Sonnet" }] });
  view.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  view.status.running.brain.ref = TALKING;
  const k = known(view);
  expect(row(k, "remembers")?.isOn).toBe(false);
  expect(pressed(k, { part: "remembers", on: true }).models.memory).toBe(BIG);
});

test("turning Thinks off says in sight that talks and facts go to the next model", () => {
  const k = turnOn(known(viewWith()), "thinks");
  expect(row(k, "thinks")?.note).toMatch(/^If off, .+ remembers too, so talks and facts go to it\.$/);
  const own = structuredClone(k.view.settings);
  own.models.memory = BIG;
  expect(row({ ...k, view: { ...k.view, settings: own } }, "thinks")?.note).toBeUndefined();
});

test("a voice that is not on this Mac is named with the macOS voice that speaks until then, in Easy too", () => {
  const states = { pokka: { state: "missing" as const, bytes: 0 } };
  const on = turnOn(known(viewWith(), [service()], states), "speaks");
  expect(missingNow(on, offerOf(on))).toEqual([]);
  speakHere(on.view.settings.voice, "uk", "pokka");
  expect(missingNow(on, offerOf(on)).map((m) => [m.text, m.ids])).toEqual([["Pokka is not on this Mac yet, so the macOS voice speaks Ukrainian.", ["pokka"]]]);
  expect(missingNow(known(viewWith({ tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }), [service()], states), { uses: new Set(["speaks"]) }).map((m) => m.ids)).toEqual([["pokka"]]);
});

test("a press names every other setting it changes", () => {
  const k = known(viewWith());
  expect(movesOf(k, pressed(k, { part: "thinks", on: true })).facts.map((f) => f.text)).toEqual(["Memory follows the model that thinks, so North Big remembers too.", "North Big joins My models."]);
});

test("put back restores exactly what was there, and is offered only while nothing it touched has changed", () => {
  const k = known(viewWith({ stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { uk: "holos-uk" } }, cloud: { services: ["lark"], speak: { service: "lark", voice: "l1", name: "Lina" } } }));
  delete k.view.settings.voice.mode;
  const before = structuredClone(k.view.settings);
  const after = turnOn(k, "thinks", "listens", "speaks").view.settings;
  const touched = touchedBy(before, after);
  expect(isAsApplied(after, touched)).toBe(true);
  expect(isAsApplied({ ...after, voice: { ...after.voice, speed: "slow" } }, touched)).toBe(true);
  expect(isAsApplied({ ...after, voice: { ...after.voice, mode: "easy" } }, touched)).toBe(false);
  expect(isAsApplied(before, [])).toBe(false);
  putBack(after, touched);
  expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(before)));
});

test.each(["easy", "manual"] as const)("whatever is pressed and taken back from %s with older choices, only the named job changes, and memory with the model it follows", (mode) => {
  const SOUTH = "model:south";
  const OF = [[NORTH, "north"], [SOUTH, "south"]] as const;
  const start = (older: NonNullable<EngineSettings["voice"]["cloud"]>): Known => {
    const view = viewWith({ mode, cloud: older, tts: { default: "macos-say", languages: mode === "easy" ? { en: "kokoro-en", uk: "pokka", pl: "pokka" } : { en: "pokka", uk: "holos-uk", pl: "pokka" } } });
    view.catalog.providers.push({ vendor: "south", label: "Southwind", name: "Southwind", connection: "api-key", keyProvider: SOUTH, suggestedModels: ["big"], modelNames: { big: "South Big" } });
    view.status.keys.push({ name: "SOUTH", label: "Southwind", provider: SOUTH, setCommand: "", state: "present" });
    return known(view, [service(), service({ id: "south", label: "Southwind", keyProvider: SOUTH })]);
  };
  const speak = { service: "south", voice: "v1", name: "Ada" };
  const olders = [{ hear: { service: "north" } }, { speak }, { hear: { service: "north" }, speak }, { hear: { service: "south" }, speak: { ...speak, service: "north" } }, {}];
  const moves = OF.flatMap(([provider, id]) => [...PARTS, "undo" as const].map((what) => ({ provider, id, what })));
  const doers = (k: Known): (string | undefined)[] => PARTS.map((part) => doerOf(k, part));
  let pressed = 0;
  const walk = (k: Known, context: Context, last: Readonly<Record<string, (Change & { press: JobPress }) | undefined>>, path: string[]): void => {
    if (path.length === 4) return;
    for (const { provider, id, what } of moves) {
      if (path.length > 1 && (what === "thinks" || what === "remembers")) continue;
      const before = k.view.settings;
      const own = last[provider];
      const offer = offerFor(k, provider)!;
      if (what === "remembers" && followsThinking(k.view, offer)) continue;
      const press = what === "undo" ? { part: own?.press.part ?? "thinks", on: own?.press.on === false } : { part: what, on: !offer.uses.has(what) };
      let next: EngineSettings | undefined = structuredClone(before);
      if (what === "undo") next = own === undefined ? undefined : takenBack(before, own);
      else if (pressJob(next, k, provider, press, { ...context, last: own }) !== undefined) next = undefined;
      if (next === undefined) continue;
      const { part } = press;
      const after = { ...k, view: { ...k.view, settings: next } };
      const at = [...path, `${id} ${what}`];
      const [was, is] = [doers(k), doers(after)];
      expect([at, PARTS.filter((p, i) => was[i] !== is[i] && p !== part && !(p === "remembers" && part === "thinks" && k.view.settings.models.memory === null))]).toEqual([at, []]);
      if (part === "thinks" && k.view.settings.models.memory === null) expect([at, doerOf(after, "remembers")]).toEqual([at, doerOf(after, "thinks")]);
      if (part !== "remembers") expect([at, offerFor(after, provider)!.uses.has(part)]).toEqual([at, press.on]);
      const earlier = structuredClone(context.earlier);
      seeView(earlier, k.view, after.view);
      if (!press.on) sawOff(earlier, after.view, part, before);
      pressed++;
      walk(after, { ...context, earlier }, { ...last, [provider]: what === "undo" ? undefined : { parts: [part], press, touched: touchedBy(before, next) } }, at);
    }
  };
  for (const older of olders) walk(start({ services: ["north", "south"], ...older }), NEW, {}, []);
  expect(pressed).toBeGreaterThan(5000);
}, 60_000);

test("a service whose only model is paused keeps its voice jobs; thinking and remembering say Paused and can't be turned on", () => {
  const k = known(viewWith({}, { myModels: [{ ref: TALKING, name: "Sonnet" }, { ref: "north:small", name: "Mine", paused: true }] }));
  expect([...offerOf(k).can]).toStrictEqual(["listens", "speaks"]);
  expect(["thinks", "remembers"].map((id) => [row(k, id)?.short, row(k, id)?.isOn, told(k, id)])).toStrictEqual([["Paused", undefined, "Mine is paused. Resume it on the page Thinks first."], ["Paused", undefined, "Mine is paused. Resume it on the page Thinks first."]]);
  const next = structuredClone(k.view.settings);
  expect(pressJob(next, k, NORTH, { part: "remembers", on: true }, NEW)).toBe("Mine is paused. Resume it on the page Thinks first.");
  expect(next.models).toStrictEqual(k.view.settings.models);
});

test("a service offers a model that works before a paused one", () => {
  const k = known(viewWith({}, { myModels: [{ ref: TALKING, name: "Sonnet" }, { ref: "north:small", name: "Mine", paused: true }, { ref: BIG, name: "North Big" }] }));
  expect(offerOf(k).model?.ref).toBe(BIG);
});
