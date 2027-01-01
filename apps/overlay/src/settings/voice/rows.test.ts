import { afterEach, expect, test } from "bun:test";
import type { SpeechState, VoiceServiceView } from "@agentic/contracts";
import type { ModelState } from "../types.js";
import { closePages, openVoice, picks, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const EAR = "whisper-large-v3-turbo";
const here: ModelState = { state: "installed", bytes: 1e6 };
const HERE = { [EAR]: here, pokka: here };
const NORTH: VoiceServiceView = { id: "north", label: "Northwind", hears: true, speaks: true, listsVoices: false, starter: { id: "v1", name: "Ada", languages: ["en"] }, key: "present", connected: true };
const TWO = { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } as const;
const CLOUD = { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } };

const open = (o: OpenOptions = {}) => openVoice({ states: HERE, ...o, voice: { tts: structuredClone(TWO), ...o.voice } });
const row = (p: VoicePageUnderTest, name: string): string[] => [...p.named(`open ${name}`).querySelectorAll(".ds-press-title, .ds-press-sub")].map((n) => n.textContent);
const speaking = (hears: string, speaks: string, via?: string): SpeechState => {
  const at = via === undefined ? {} : { via };
  return { hears: { name: hears, ...at }, hearsAgain: [], speaks: [{ langs: ["en"], model: { name: speaks, ...at } }] };
};

test("in every setup Languages is the first row of the page, and the whole row of each job opens its page", async () => {
  for (const mode of ["easy", "manual", "cloud"] as const) {
    const p = await open({ services: [NORTH], voice: { mode } });
    expect([...p.main().querySelectorAll<HTMLElement>("button[data-setting]")].map((n) => n.dataset["setting"]).slice(0, 3)).toEqual(["languages", "listens-with", "speaks-with"]);
    expect(row(p, "languages")).toEqual(["Languages", "English and Ukrainian"]);
    for (const page of ["languages", "listens", "speaks"]) p.named(`open ${page}`).click();
    expect(p.doors()).toEqual(["languages", "listens", "speaks"]);
    expect(p.main().querySelectorAll('[name^="menu "], [name="replyLanguage"]')).toHaveLength(0);
    closePages();
  }
});

test("Listens and Speaks say who does the job now, as Engine reports it, also when that is not the choice", async () => {
  const local = await open({ view: { speech: speaking("Whisper", "macOS system voice") } });
  expect([row(local, "listens"), row(local, "speaks")]).toEqual([["Listens", "Whisper, on this Mac"], ["Speaks", "macOS system voice, on this Mac"]]);
  closePages();
  const away = await open({ services: [NORTH], voice: { mode: "cloud", cloud: CLOUD }, view: { speech: speaking("Northwind", "Ada", "Northwind") } });
  expect([row(away, "listens"), row(away, "speaks")]).toEqual([["Listens", "Northwind"], ["Speaks", "Ada, with Northwind"]]);
  closePages();
  const failed = await open({ view: { speech: "failed" } });
  expect(row(failed, "listens")).toEqual(["Listens", "Voice did not start"]);
});

test("while Voice is off the rows name what was chosen and when it starts", async () => {
  const p = await open({ services: [NORTH], voice: { enabled: false, mode: "cloud", cloud: { services: ["north"], hear: { service: "north" } } }, view: { speech: "off" } });
  expect([row(p, "listens"), row(p, "speaks")]).toEqual([["Listens", "Northwind, once Voice is on"], ["Speaks", "Pokka, once Voice is on"]]);
});

test("names that do not fit one line become a count that still says where they work", async () => {
  const voices = (...via: (string | undefined)[]): SpeechState => ({ hears: { name: "Whisper" }, hearsAgain: [], speaks: via.map((v, i) => ({ langs: [`l${i}`], model: { name: ["Pokka", "Kokoro (English)", "macOS system voice"][i]!, ...(v === undefined ? {} : { via: v }) } })) });
  const says = async (o: OpenOptions): Promise<string | undefined> => {
    const p = await open(o);
    const text = row(p, "speaks")[1];
    closePages();
    return text;
  };
  expect(await says({ view: { speech: voices(undefined, undefined) } })).toBe("Pokka, Kokoro, on this Mac");
  expect(await says({ view: { speech: voices(undefined, undefined, undefined) } })).toBe("3 voices, on this Mac");
  expect(await says({ view: { speech: voices(undefined, "Northwind", undefined) } })).toBe("3 voices, some with Northwind");
  expect(await says({ voice: { enabled: false, mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk", pl: "pokka" } } } })).toBe("3 voices, once Voice is on");
});

test("with Voice off, Cloud does not say that the service hears you now or that something goes to it", async () => {
  const says = async (voice: OpenOptions["voice"]): Promise<(string | undefined)[]> => {
    const p = await open({ services: [NORTH], voice: { enabled: false, mode: "cloud", ...voice } });
    const text = [".field-label", ".hint"].map((x) => p.main().querySelector(`.v-setup ${x}`)?.textContent);
    closePages();
    return text;
  };
  const note = "Voice is off, nothing goes there";
  expect(await says({ cloud: CLOUD })).toEqual(["Northwind will hear you and speak", note]);
  expect(await says({ cloud: { services: ["north"], hear: CLOUD.hear } })).toEqual(["Northwind will hear you", note]);
  expect(await says({ cloud: { services: ["north"], speak: CLOUD.speak } })).toEqual(["Northwind will speak", note]);
});

test("the setup says what it really does: a service that can't work is not said to hear you", async () => {
  const says = (p: VoicePageUnderTest): (string | undefined)[] => [".field-label", ".hint"].map((x) => p.main().querySelector(`.v-setup ${x}`)?.textContent);
  const lost = await open({ services: [{ ...NORTH, key: "missing" }], voice: { mode: "cloud", cloud: CLOUD } });
  expect(says(lost)).toEqual(["Northwind is chosen but can't work", "Its key is missing"]);
  closePages();
  const gone = await open({ services: [], voice: { mode: "cloud", cloud: CLOUD } });
  expect(says(gone)).toEqual(["north is chosen but can't work", "Not in this Engine version"]);
  closePages();
  const p = await open({ voice: { mode: "easy" } });
  expect(says(p)).toEqual(["Engine picks the models", "Free, on this Mac"]);
});

const addPolish = async (p: VoicePageUnderTest): Promise<void> => {
  await p.click("add-language");
  await p.find("Polish");
  p.pickRow(picks(p)[0]!).click();
  await p.c.flush();
};

test("a language is added and removed on Easy too, and the setup stays Easy, also when it was never saved", async () => {
  const p = await open();
  expect(p.voice().mode).toBeUndefined();
  const kept = structuredClone(p.voice());
  await addPolish(p);
  expect(p.voice()).toEqual({ ...kept, mode: "easy", tts: { default: "macos-say", languages: { ...TWO.languages, pl: "pokka" } } });
  expect(p.languages().querySelector('[data-language="pl"]')?.textContent).toContain("Pokka speaks it");
  expect(document.activeElement).toBe(p.named("add-language"));
  p.languages().querySelector<HTMLElement>('[data-remove-voice="pl"]')!.click();
  await p.c.flush();
  expect(p.voice()).toEqual({ ...kept, mode: "easy" });
});

test("on Cloud an added language is spoken by the service, and nothing is downloaded for it", async () => {
  const p = await open({ states: { [EAR]: here }, services: [NORTH], voice: { mode: "cloud", cloud: CLOUD } });
  await p.click("add-language");
  await p.find("Polish");
  expect(p.pickRow("pl").textContent).toContain("Northwind will speak it");
  p.pickRow("pl").click();
  await p.c.flush();
  expect([p.voice().mode, p.voice().tts.languages.pl, p.posts]).toEqual(["cloud", "pokka", []]);
  expect(p.languages().querySelector('[data-language="pl"]')?.textContent).toContain("Northwind speaks it");
});
