import { expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { applyOffer, consentFor, doesNow, FIRST_CHOICE, isAsApplied, missingNow, offerFor, partRows, putBack, touchedBy, type Choice, type Known, type Offer } from "./one-key.js";
import { BIG, EARS_ONLY, LARK, modelsView, NORTH, service, TALKING, uses, viewWith } from "./one-key.test-util.js";
import type { EngineSettings, SettingsView } from "./types.js";

const [OTHER = ""] = TALKING.split(":");
const known = (view: SettingsView, services: VoiceServiceView[] = [service()], states = {}): Known => ({ view, services, models: modelsView(states) });
const offerOf = (k: Known): Offer => {
  const offer = offerFor(k, NORTH);
  if (offer === undefined) throw new Error("no offer");
  return offer;
};
const choose = (more: Partial<Choice>): Choice => ({ ...FIRST_CHOICE, ...more });
function applied(k: Known, choice: Choice = FIRST_CHOICE): EngineSettings {
  const next = structuredClone(k.view.settings);
  expect(applyOffer(next, k, offerOf(k), choice)).toBeUndefined();
  return next;
}
const lines = (k: Known, choice: Choice = FIRST_CHOICE): Record<string, string> => Object.fromEntries(partRows(k, offerOf(k), choice).map((r) => [r.id, r.line]));
const options = (k: Known, id: string, choice: Choice = FIRST_CHOICE): string[] | undefined => partRows(k, offerOf(k), choice).find((r) => r.id === id)?.pick?.options.map((o) => o.value);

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
  const further = (known: Known): string[] => [...offerOf(known).can].filter((p) => p !== "remembers");
  expect(further(k)).toStrictEqual(["thinks", "listens", "speaks"]);
  expect(further(known(viewWith(), [EARS_ONLY]))).toStrictEqual(["thinks", "listens"]);
  const after = known({ ...k.view, settings: applied(k) });
  expect(further(after)).toStrictEqual([]);
  expect(doesNow(after.view, offerOf(after))).toBe("Thinks, listens and speaks for you.");
});

test("one edit switches thinking, hearing and speaking, and leaves the voice switch, tasks and the rest alone", () => {
  const k = known(viewWith({ enabled: false, speed: "fast", speakers: { pokka: "uk" } }, { limits: undefined }));
  const next = applied(k);
  const { models, voice, myModels } = next;
  expect(models).toEqual({ brain: BIG, fast: BIG, memory: TALKING });
  expect(myModels?.map((m) => m.ref)).toEqual([TALKING, BIG]);
  expect(voice).toEqual({ ...k.view.settings.voice, mode: "cloud", cloud: { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } } });
  const { settings } = k.view;
  for (const key of ["memory", "proactivity", "presence", "hotkeys", "endpoints"] as const) expect(next[key]).toEqual(settings[key]);
});

test("memory stays with the model that talked before, unless Remembers is on or it had a model of its own", () => {
  const k = known(viewWith());
  expect(applied(k).models.memory).toBe(TALKING);
  expect(applied(k, choose({ on: { remembers: true } })).models.memory).toBe(BIG);
  expect(applied(k, choose({ on: { thinks: false } })).models).toEqual({ brain: null, fast: null, memory: null });
  const own = viewWith({}, { models: { brain: null, fast: null, memory: `${OTHER}:small` } });
  expect(applied(known(own)).models.memory).toBe(`${OTHER}:small`);
});

test("with no model that talked before, the list says that memory follows, and names it before the yes", () => {
  const view = viewWith({}, { agent: "mock" });
  const k = known(view);
  expect(lines(k)["remembers"]).toBe("North Big. It follows the model that thinks");
  expect(consentFor(k, offerOf(k), FIRST_CHOICE).sent).toContain("the talks and facts Engine remembers");
  expect(applied(k).models.memory).toBe(BIG);
});

test("a cloud voice saved long ago does not wake up when only hearing is switched on", () => {
  const cloud = { services: ["north", "lark"], hear: { service: "lark" }, speak: { service: "lark", voice: "l1", name: "Lina" } };
  const k = known(viewWith({ cloud }), [service(), LARK]);
  expect(applied(k, choose({ on: { speaks: false } })).voice.cloud).toEqual({ services: ["north", "lark"], hear: { service: "north" } });
  expect(applied(k, choose({ on: { listens: false } })).voice.cloud).toEqual({ services: ["north", "lark"], speak: { service: "north", voice: "v1", name: "Ada" } });
  expect(applied(known(k.view, [EARS_ONLY, LARK])).voice.cloud).toEqual({ services: ["north", "lark"], hear: { service: "north" } });
});

test("another cloud service that speaks now keeps speaking when the new one can't or is switched off", () => {
  const speak = { service: "lark", voice: "l7", name: "Lena" };
  const view = viewWith({ mode: "cloud", cloud: { services: ["lark"], speak } });
  const deaf = known(view, [EARS_ONLY, LARK]);
  expect(applied(deaf).voice.cloud).toEqual({ services: ["lark", "north"], hear: { service: "north" }, speak });
  expect(partRows(deaf, offerOf(deaf), FIRST_CHOICE).find((r) => r.id === "speaks")?.pick?.value).toBe("now");
  expect(applied(known(view, [service(), LARK]), choose({ on: { speaks: false } })).voice.cloud?.speak).toEqual(speak);
});

test("switching on only the model that thinks changes nothing about the voice", () => {
  const k = known(viewWith({ stt: "parakeet-tdt-0.6b-v3" }));
  expect(applied(k, choose({ on: { listens: false, speaks: false } })).voice).toEqual(k.view.settings.voice);
});

test("a part the service lacks is in the list with the model of Easy, and can be changed there", () => {
  const k = known(viewWith({ tts: { default: "macos-say", languages: { uk: "macos-say" } } }), [EARS_ONLY, { ...LARK, connected: true }]);
  k.view.settings.voice.cloud = { services: ["lark"] };
  const row = partRows(k, offerOf(k), FIRST_CHOICE).find((r) => r.id === "speaks");
  expect(row).not.toHaveProperty("isOn");
  expect(row?.pick?.value).toBe("easy");
  expect(row?.pick?.options.map((o) => o.label)).toEqual(["Pokka", "macOS system voice", "ZONOS3-Mini", "Larkspur"]);
  expect(applied(k).voice).toMatchObject({ mode: "cloud", tts: { languages: { en: "pokka", uk: "pokka" } } });
  expect(applied(k, choose({ standIn: { speaks: "model zonos3-mini" } })).voice.tts.languages).toEqual({ en: "zonos3-mini", uk: "zonos3-mini" });
  const other = choose({ standIn: { speaks: "service lark" } });
  expect(applied(k, other).voice).toMatchObject({ cloud: { speak: { service: "lark", voice: "l1", name: "Lina" } }, tts: { languages: { uk: "macos-say" } } });
  const { sent: said, terms } = consentFor(k, offerOf(k), other);
  expect(said).toContain("What Engine says aloud goes to Larkspur.");
  expect(terms.map((t) => t.label)).toEqual(["Northwind", "Larkspur"]);
});

test("an added language the service does not list has its own line: the service's voice speaks it, and a local one can be picked", () => {
  const k = known(viewWith({ tts: { default: "macos-say", languages: { en: "pokka", uk: "macos-say", pl: "macos-say" } } }));
  const rows = partRows(k, offerOf(k), FIRST_CHOICE);
  expect(rows.map((r) => r.id)).toEqual(["thinks", "listens", "speaks", "uk", "remembers"]);
  expect(rows[3]).toMatchObject({ title: "Ukrainian", isUnder: true, line: "Northwind doesn't list this language. Its voice speaks it anyway.", pick: { value: "service north" } });
  expect(options(k, "uk")?.slice(0, 3)).toEqual(["service north", "model pokka", "model holos-uk"]);
  expect(applied(k).voice.tts).toEqual(k.view.settings.voice.tts);
  expect(applied(k).voice.cloud).not.toHaveProperty("localLanguages");
  const kept = applied(k, choose({ languages: { uk: "model holos-uk" } })).voice;
  expect([kept.tts.languages, kept.cloud?.localLanguages]).toEqual([{ en: "pokka", uk: "holos-uk", pl: "macos-say" }, ["uk"]]);
  expect(options(k, "uk", choose({ on: { speaks: false } }))).toBeUndefined();
});

test("a language already kept on this Mac stays there and has its line, also when the service lists it, until its voice is picked", () => {
  const cloud = { services: [], localLanguages: ["uk", "pl"] as ("uk" | "pl")[] };
  const k = known(viewWith({ tts: { default: "macos-say", languages: { en: "pokka", uk: "holos-uk", pl: "pokka" } }, cloud }));
  expect([lines(k)["uk"], lines(k)["pl"]]).toEqual(["Northwind doesn't list this language. This speaks it.", "This speaks it"]);
  expect(applied(k).voice).toMatchObject({ tts: { languages: { uk: "holos-uk", pl: "pokka" } }, cloud: { localLanguages: ["uk", "pl"] } });
  const back = choose({ languages: { uk: "service north", pl: "service north" } });
  expect(lines(k, back)["pl"]).toBe("Its voice speaks it");
  expect(applied(k, back).voice.cloud).not.toHaveProperty("localLanguages");
});

test("Manual's table is written only where it differs, and the row says so", () => {
  const same = known(viewWith());
  expect(applied(same).voice.tts).toEqual(same.view.settings.voice.tts);
  expect(lines(same)["uk"]).not.toContain("Manual");
  const other = known(viewWith({ stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }));
  const local = choose({ languages: { uk: "model pokka" } });
  expect(lines(other, local)["uk"]).toContain("In Voice, Manual will use it too");
  expect(applied(other, local).voice.tts.languages).toEqual({ en: "kokoro-en", uk: "pokka" });
  const onlySpeaks = choose({ on: { listens: false } });
  expect(lines(other, onlySpeaks)["listens"]).toBe("Northwind instead of Whisper large-v3-turbo on this Mac. Whisper large-v3-turbo on this Mac keeps doing this. In Voice, Manual will use it too.");
  expect(applied(other, onlySpeaks).voice).toMatchObject({ stt: "whisper-large-v3-turbo" });
});

test("a part switched off keeps the models a person picked in Manual", () => {
  const k = known(viewWith({ mode: "manual", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }));
  expect(applied(k, choose({ on: { listens: false } })).voice.stt).toBe("parakeet-tdt-0.6b-v3");
  expect(applied(k, choose({ on: { speaks: false } })).voice.tts).toEqual(k.view.settings.voice.tts);
});

test("before the yes the list names what goes out, for the parts that are on only", () => {
  const k = known(viewWith({ enabled: false }));
  const said = (on: Choice["on"]): string => {
    const { sent, facts } = consentFor(k, offerOf(k), choose({ on }));
    return [sent, ...facts.map((f) => f.text)].join(" ");
  };
  expect(said({})).toBe("Your messages, your voice and what Engine says aloud will go to Northwind and are paid with your key. With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer, even with Remembers off. Tasks and rituals use the model that thinks, so what they read goes there too. Voice is off now. Listening and speaking start when Voice is on. Nothing changes until you press the button.");
  expect(said({ thinks: false, speaks: false })).toStartWith("Your voice will go to Northwind and is paid with your key. Voice is off now.");
  expect(said({ thinks: false, speaks: false })).not.toContain("remembers about you");
  expect(said({ remembers: true })).toContain("and what it reads to answer. Tasks and rituals");
  const talking = known(viewWith({ enabled: true }));
  expect(consentFor(talking, offerOf(talking), choose({ on: { listens: false } })).facts.map((f) => f.text)).toContain("While Engine listens, words it hears from other people or a TV can go there as text too.");
  expect(consentFor(talking, offerOf(talking), choose({ on: { thinks: false } })).facts.map((f) => f.text).join(" ")).not.toContain("a TV");
  const none = consentFor(k, offerOf(k), choose({ on: { thinks: false, listens: false, speaks: false } }));
  expect([none.sent, none.facts, none.terms]).toEqual(["Nothing is switched on, so nothing goes anywhere.", [], []]);
  expect(consentFor(k, offerOf(k), FIRST_CHOICE).sent).toBe("Your messages, your voice and what Engine says aloud will go to Northwind and are paid with your key.");
  expect(consentFor(k, offerOf(k), FIRST_CHOICE).terms).toEqual([{ label: "Northwind", text: "Northwind keeps recordings for 9 days.", at: "https://north.invalid/data" }]);
});

test("what the key does now is read from the settings, and waits for Voice to be on", () => {
  const k = known(viewWith({ enabled: false }));
  const after = known({ ...k.view, settings: applied(k) });
  expect(doesNow(after.view, offerOf(after))).toBe("Thinks for you. Listens and speaks when Voice is on.");
  after.view.settings.voice.mode = "easy";
  expect(uses(offerOf(after))).toEqual(["thinks"]);
});

test("a model that is forced from outside is not offered, and the row says why", () => {
  const view = viewWith();
  view.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  const k = known(view);
  expect(partRows(k, offerOf(k), FIRST_CHOICE)[0]).toEqual({ id: "thinks", title: "Thinks", short: "An environment variable decides this", line: "AGENTIC_MODEL_BRAIN is set on this Mac, so it decides which model answers" });
  expect(applied(k).models).toEqual(view.settings.models);
});

test("a stand-in that is not on this Mac shows its size before, and until it is there the macOS voice is named", () => {
  const states = { pokka: { state: "missing" as const, bytes: 0 } };
  const k = known(viewWith(), [service()], states);
  const local = choose({ languages: { uk: "model pokka" } });
  expect(lines(k, local)["uk"]).toBe("Northwind doesn't list this language. This speaks it. 497 MB to download.");
  const byService = known({ ...k.view, settings: applied(k) }, [service()], states);
  expect(missingNow(byService, offerOf(byService))).toEqual([]);
  const after = known({ ...k.view, settings: applied(k, local) }, [service()], states);
  expect(missingNow(after, offerOf(after)).map((m) => [m.text, m.ids])).toEqual([["Pokka is not on this Mac yet, so the macOS voice speaks Ukrainian.", ["pokka"]]]);
  expect(missingNow(known(after.view), offerOf(after))).toEqual([]);
});

test("put back restores exactly what was there, and is offered only while nothing it touched has changed", () => {
  const k = known(viewWith({ stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { uk: "holos-uk" } }, cloud: { services: ["lark"], speak: { service: "lark", voice: "l1", name: "Lina" } } }));
  delete k.view.settings.voice.mode;
  const before = structuredClone(k.view.settings);
  const after = applied(k);
  const touched = touchedBy(before, after);
  expect(isAsApplied(after, touched)).toBe(true);
  expect(isAsApplied({ ...after, voice: { ...after.voice, speed: "slow" } }, touched)).toBe(true);
  expect(isAsApplied({ ...after, voice: { ...after.voice, mode: "easy" } }, touched)).toBe(false);
  expect(isAsApplied(before, [])).toBe(false);
  putBack(after, touched);
  expect(JSON.parse(JSON.stringify(after))).toEqual(JSON.parse(JSON.stringify(before)));
});
