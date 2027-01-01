import { afterEach, expect, test } from "bun:test";
import { VOICE_MODELS, type SpeechState, type VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../../ui/tooltip/tooltip.test-util.js";
import type { ModelState } from "../types.js";
import { closePages, json, openVoice, picks, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const WHISPER = "whisper-large-v3-turbo";
const PARAKEET = "parakeet-tdt-0.6b-v3";
const here: ModelState = { state: "installed", bytes: 1e6 };
const NORTH: VoiceServiceView = { id: "north", label: "Northwind", hears: true, speaks: true, listsVoices: false, starter: { id: "v1", name: "Ada", languages: ["en"] }, key: "present", connected: true };
const SPEAK = { service: "north", voice: "v1", name: "Ada" };
const tts = (...langs: ("uk" | "ja")[]) => ({ default: "macos-say", languages: { en: "pokka", ...Object.fromEntries(langs.map((l) => [l, "pokka"])) } });
const speaks = (...groups: NonNullable<Exclude<SpeechState, string>["speaks"]>): SpeechState => ({ hears: { name: "Whisper large-v3-turbo" }, hearsAgain: [], speaks: groups });

const open = (o: OpenOptions = {}) => openVoice({ states: { [WHISPER]: here, [PARAKEET]: here, pokka: here }, services: [NORTH], ...o });
const add = async (p: VoicePageUnderTest, name: string): Promise<void> => {
  await p.click("add-language");
  await p.find(name);
  p.pickRow(picks(p)[0]!).click();
  await p.c.flush();
};
const row = (p: VoicePageUnderTest, lang: string): HTMLElement => p.languages().querySelector<HTMLElement>(`[data-language="${lang}"]`)!;
const line = (p: VoicePageUnderTest, lang: string): string | undefined => row(p, lang).querySelector(".hint")?.textContent;
const why = (p: VoicePageUnderTest, lang: string): string => pointsIn(row(p, lang)).map((x) => x.text).join(" ");
const unheard = (p: VoicePageUnderTest): HTMLElement | null => p.languages().querySelector<HTMLElement>('[data-note="unheard"]');
const problem = (p: VoicePageUnderTest, page: HTMLElement = p.languages()): string => page.querySelector('[data-note="voice-problem"]')?.textContent ?? "no place for it";

test("on Cloud a language that the listening model of this Mac does not know is named, and one press gives a model that does, still on Cloud", async () => {
  const p = await open({ states: { [PARAKEET]: here, pokka: here }, voice: { mode: "cloud", stt: PARAKEET, tts: tts(), cloud: { services: ["north"], speak: SPEAK } } });
  expect(unheard(p)).toBeNull();
  await add(p, "Japanese");
  expect(unheard(p)?.textContent).toContain("does not know Japanese, so Engine may not notice when you speak it.");
  expect([p.voice().stt, p.posts]).toEqual([PARAKEET, []]);
  await p.click("unheard");
  await p.c.flush();
  expect(p.voice()).toMatchObject({ mode: "cloud", stt: WHISPER, cloud: { speak: SPEAK } });
  expect(p.posts.map((x) => x.body)).toEqual([{ model: WHISPER }]);
  expect(unheard(p)).toBeNull();
  expect(document.activeElement).toBe(p.named("add-language"));
});

test("on Easy it is said too, and the way out is Listens, because another model means leaving Easy", async () => {
  const models = VOICE_MODELS.map((m) => (m.id === WHISPER ? { ...m, languages: ["en" as const] } : m));
  const p = await open({ models, voice: { mode: "easy", stt: PARAKEET, tts: tts() } });
  await add(p, "Ukrainian");
  expect(unheard(p)?.textContent).toContain("Whisper large-v3-turbo hears you first and does not know Ukrainian");
  await p.click("unheard");
  expect([p.doors(), p.voice().mode, p.voice().stt]).toEqual([["listens"], "easy", PARAKEET]);
});

test("while a service hears, nothing is said about the models of this Mac, until Engine reports that this Mac hears instead", async () => {
  const voice = { mode: "cloud" as const, stt: PARAKEET, tts: tts("ja"), cloud: { services: ["north"], hear: { service: "north" } } };
  const away = await open({ voice });
  expect(unheard(away)).toBeNull();
  closePages();
  const local = await open({ voice, view: { speech: { hears: { name: "Parakeet TDT 0.6B v3 (multilingual)" }, hearsAgain: [], speaks: [] } } });
  expect(unheard(local)?.textContent).toContain("does not know Japanese");
});

test("a refused download is said on Languages in every setup and on Voice, and stays through the checks of the page until the next press", async () => {
  for (const mode of ["manual", "easy"] as const) {
    let isRefused = true;
    const p = await open({ states: { [WHISPER]: here }, voice: { mode, tts: tts("uk") }, answer: (path) => (isRefused && path.endsWith("/download") ? json(409, { error: "busy", detail: "No room on this disk." }) : undefined) });
    const ask = async (): Promise<void> => { await p.click(mode === "manual" ? "load speak uk" : "load needed"); };
    expect(problem(p)).toBe("");
    await ask();
    for (let i = 0; i < 3; i++) {
      p.live.recheck();
      await settle();
    }
    expect([problem(p), problem(p, p.main())]).toEqual(["No room on this disk.", "No room on this disk."]);
    isRefused = false;
    await ask();
    expect([problem(p), problem(p, p.main())]).toEqual(["", ""]);
    closePages();
  }
});

test("a language the service does not list is said the same way as on Speaks", async () => {
  const p = await open({ voice: { mode: "cloud", tts: tts("uk"), cloud: { services: ["north"], speak: SPEAK } } });
  expect([line(p, "en"), line(p, "uk")]).toEqual(["Northwind speaks it", "Not listed. Northwind speaks it"]);
  expect(why(p, "uk")).toContain("Northwind doesn't list this language. Its voice speaks it anyway.");
  await p.click("add-language");
  await p.find("Polish");
  expect(p.pickRow("pl").textContent).toContain("Not listed. Northwind will speak it");
});

test("a language names the voice that speaks it now, not the one that is still to be downloaded", async () => {
  const p = await open({ states: { [WHISPER]: here }, voice: { mode: "easy", tts: tts() } });
  expect(line(p, "en")).toBe("macOS system voice speaks it now");
  expect(why(p, "en")).toBe("Pokka speaks it once it has downloaded.");
  p.set({ [WHISPER]: here, pokka: here });
  p.live.recheck();
  await settle();
  expect(line(p, "en")).toBe("Pokka speaks it");
});

test("what Engine reports about a language goes before the choice, and with Voice off nothing is said to speak", async () => {
  const cloud = { services: ["north"], speak: SPEAK };
  const p = await open({ voice: { mode: "cloud", tts: tts("uk"), cloud }, view: { speech: speaks({ langs: ["en"], model: { name: "Ada", via: "Northwind" } }, { langs: ["uk"], model: { name: "Pokka (one voice, 21 languages)" } }) } });
  expect([line(p, "en"), line(p, "uk")]).toEqual(["Northwind speaks it", "Pokka speaks it now"]);
  closePages();
  const silent = await open({ voice: { mode: "easy", tts: tts() }, view: { speech: speaks({ langs: ["en"] }) } });
  expect(line(silent, "en")).toBe("Nothing speaks it now");
  closePages();
  const off = await open({ voice: { enabled: false, mode: "cloud", tts: tts(), cloud }, view: { speech: "off" } });
  expect(line(off, "en")).toBe("Northwind, once Voice is on");
});
