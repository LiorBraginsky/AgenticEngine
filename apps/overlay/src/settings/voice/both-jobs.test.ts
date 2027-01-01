import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { OFFER_MS, TOAST_MS } from "../controller.js";
import type { ModelState } from "../types.js";
import { closePages, HELPER, openVoice, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const EAR = "whisper-large-v3-turbo";
const here = (mb: number): ModelState => ({ state: "installed", bytes: mb * 1e6 });
const HERE = { [EAR]: here(1615), pokka: here(497), "kokoro-en": here(345) };
const service = (id: string, label: string, more: Partial<VoiceServiceView> = {}): VoiceServiceView => ({ id, label, hears: true, speaks: true, listsVoices: true, key: "present", connected: false, ...more });
const NORTH = service("north", "Northwind", { starter: { id: "v1", name: "Ada", languages: ["en", "pl"] }, terms: { text: "Northwind keeps recordings.", at: "https://north.invalid/data", brief: { badge: "Free tier: not private", line: "People may read it", points: [{ title: "Who", text: "People at North." }] } } });
const EARS = service("ears", "Eastwind", { speaks: false, listsVoices: false });
const LARK = service("lark", "Larkspur", { starter: { id: "l1", name: "Lina", languages: ["en", "uk"] } });
const VOICES = { reachable: true as const, voices: [{ id: "v1", name: "Ada", sample: false }, { id: "v2", name: "Bruno", sample: false }] };
const USE = "Use its voice too";
const LISTEN = "Let it listen too";

const open = (o: OpenOptions = {}) => openVoice({ states: HERE, voices: VOICES, services: [NORTH, EARS, LARK], ...o, voice: { mode: "easy", stt: "engine-parakeet", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "pokka" } }, ...o.voice } });
const toast = (p: VoicePageUnderTest): HTMLElement => p.host.querySelector<HTMLElement>("[data-toast]")!;
const said = (p: VoicePageUnderTest): string | undefined => toast(p).querySelector(".st-toast-text")?.textContent;
const about = (p: VoicePageUnderTest): string | undefined => toast(p).querySelector(".hint")?.textContent;
const buttons = (p: VoicePageUnderTest): string[] => [...toast(p).querySelectorAll("button")].map((b) => b.textContent);
const saved = async (p: VoicePageUnderTest): Promise<void> => {
  await settle();
  await p.c.flush();
  await settle();
};
const press = async (p: VoicePageUnderTest, job: "listens" | "speaks", item: string): Promise<void> => {
  p.live.opened(job);
  await settle();
  p[job]().querySelector<HTMLElement>(`[data-item="${item}"]`)!.click();
  await saved(p);
};
const more = async (p: VoicePageUnderTest, label: string): Promise<void> => {
  const button = [...toast(p).querySelectorAll("button")].find((b) => b.textContent === label)!;
  button.focus();
  button.click();
  await saved(p);
};

test("a service chosen on Listens offers its voice, says what that sends and what it costs, and does nothing until the press", async () => {
  const p = await open();
  await press(p, "listens", "service north");
  expect([said(p), about(p), buttons(p)]).toEqual(["Northwind listens now.", "Its voice sends Engine's answers. Ukrainian not listed. Free tier: not private. Any cost goes to your key", [USE, "Undo"]]);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
  await more(p, USE);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } });
  expect([said(p), about(p), buttons(p)]).toStrictEqual(["Northwind listens and speaks now.", undefined, ["Undo"]]);
  expect(document.activeElement?.textContent).toBe("Undo");
});

test("one Undo after the second press puts back both jobs exactly, also once the page was left", async () => {
  const p = await open();
  const before = structuredClone(p.voice());
  await press(p, "listens", "service north");
  await more(p, USE);
  p.live.left();
  await more(p, "Undo");
  expect(p.voice()).toEqual(before);
  expect(said(p)).toBe("Undone");
});

test("Undo of both leaves alone what was changed elsewhere between the two presses", async () => {
  const p = await open();
  const before = structuredClone(p.voice());
  await press(p, "listens", "service north");
  p.elsewhere((s) => { s.voice.speed = "fast"; });
  await more(p, USE);
  await more(p, "Undo");
  expect(p.voice()).toEqual({ ...before, speed: "fast" });
});

test("a voice chosen on Speaks offers to let the service listen too, with the download it needs, which starts only with the press", async () => {
  const p = await open({ states: { ...HERE, [HELPER.id]: { state: "missing", bytes: 0 } } });
  await press(p, "speaks", "service north v2");
  expect([said(p), about(p), buttons(p), p.posts]).toEqual(["Northwind speaks now.", "Listening sends your voice. 10 MB to download. Free tier: not private. Any cost goes to your key", [LISTEN, "Undo"], []]);
  await more(p, LISTEN);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v2", name: "Bruno" } });
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: HELPER.id } }]);
});

test("nothing is offered by a service that can't do the other job, already does it, or would speak no language, nor by a model on this Mac", async () => {
  const p = await open();
  await press(p, "listens", "service ears");
  expect([said(p), buttons(p)]).toEqual(["Eastwind listens now.", ["Undo"]]);
  await press(p, "listens", `voice ${EAR}`);
  expect([said(p), buttons(p)]).toEqual(["Saved", ["Undo"]]);
  closePages();
  const speaking = await open({ voice: { mode: "cloud", cloud: { services: ["north"], speak: { service: "north", voice: "v2", name: "Bruno" } } } });
  await press(speaking, "listens", "service north");
  expect([said(speaking), buttons(speaking)]).toEqual(["Northwind listens and speaks now.", ["Undo"]]);
  closePages();
  const local = await open({ voice: { mode: "cloud", cloud: { services: [], localLanguages: ["en", "uk"] } } });
  await press(local, "listens", "service north");
  expect(buttons(local)).toEqual(["Undo"]);
});

test("another service that speaks gives way only to the press; a language that stays on this Mac is named before", async () => {
  const speak = { service: "lark", voice: "l1", name: "Lina" };
  const p = await open({ voice: { enabled: false, mode: "cloud", cloud: { services: ["lark"], speak, localLanguages: ["uk"] } } });
  await press(p, "listens", "service north");
  expect(p.voice().cloud).toMatchObject({ hear: { service: "north" }, speak });
  expect([said(p), about(p)]).toEqual(["Northwind listens when Voice is on.", "Its voice sends Engine's answers. It replaces Lina from Larkspur. Ukrainian stays on this Mac. Free tier: not private. Any cost goes to your key"]);
  await more(p, USE);
  expect(p.voice().cloud).toMatchObject({ speak: { service: "north", voice: "v1" }, localLanguages: ["uk"] });
});

test("the offer to listen names the service that would stop listening", async () => {
  const p = await open({ voice: { mode: "cloud", cloud: { services: ["ears"], hear: { service: "ears" } } } });
  await press(p, "speaks", "service north v2");
  expect(about(p)).toBe("Listening sends your voice. It replaces Eastwind. Free tier: not private. Any cost goes to your key");
});

test("an offer pressed when the service already speaks changes nothing, and Undo of a later change leaves the voice alone", async () => {
  const p = await open();
  await press(p, "listens", "service north");
  const speak = { service: "north", voice: "v1", name: "Ada" };
  p.elsewhere((s) => { s.voice.cloud = { ...s.voice.cloud!, speak }; });
  await p.c.load();
  await more(p, USE);
  p.c.edit((d) => { d.voice.speed = "fast"; });
  await saved(p);
  expect(p.c.undo()).toBe(true);
  await saved(p);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak });
});

test("Undo in the notice gives the focus back to the choice it was about", async () => {
  const p = await open();
  p.live.opened("listens");
  await settle();
  const item = p.listens().querySelector<HTMLElement>('[data-item="service north"]')!;
  item.focus();
  const name = document.activeElement?.getAttribute("name");
  item.click();
  await saved(p);
  await more(p, "Undo");
  expect([said(p), document.activeElement?.getAttribute("name")]).toEqual(["Undone", name]);
  expect(p.listens().contains(document.activeElement)).toBe(true);
});

test("a refused save of the second job keeps the first one and says so; the same Undo still takes the first back", async () => {
  let isRefused = false;
  const p = await open({ refuseSave: () => isRefused });
  const before = structuredClone(p.voice());
  await press(p, "listens", "service north");
  isRefused = true;
  await more(p, USE);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
  expect(said(p)).toStartWith("Not saved.");
  toast(p).querySelector<HTMLElement>('[data-action="discard"]')!.click();
  await saved(p);
  isRefused = false;
  expect(p.c.undo()).toBe(true);
  await saved(p);
  expect(p.voice()).toEqual(before);
});

test("two quick presses on the offer are one, and while the answer is slow the offer stays in place", async () => {
  const gate = Promise.withResolvers<void>();
  const p = await open();
  await press(p, "listens", "service north");
  p.hold(gate.promise);
  const button = [...toast(p).querySelectorAll("button")].find((b) => b.textContent === USE)!;
  button.click();
  await settle();
  const again = [...toast(p).querySelectorAll("button")].find((b) => b.textContent === USE)!;
  again.click();
  await settle();
  expect(said(p)).toBe("Northwind listens now.");
  gate.resolve();
  await saved(p);
  expect([said(p), p.saves()]).toEqual(["Northwind listens and speaks now.", 2]);
  await more(p, "Undo");
  expect(p.voice().mode).toBe("easy");
});

test("an offer gives time to read it, and does not go while the keyboard is on it", async () => {
  const p = await open({ clock: true });
  await press(p, "listens", "service north");
  p.pass(TOAST_MS);
  expect(toast(p).hidden).toBe(false);
  [...toast(p).querySelectorAll("button")][0]!.focus();
  p.pass(OFFER_MS);
  expect(toast(p).hidden).toBe(false);
  (document.activeElement as HTMLElement).blur();
  p.pass(TOAST_MS);
  expect(toast(p).hidden).toBe(true);
});

test("the same choice made elsewhere in Settings offers nothing", async () => {
  const p = await open({ voice: { mode: "cloud", cloud: { services: ["north"] } } });
  p.live.opened("main");
  p.c.edit((d) => { d.voice.cloud = { services: ["north"], hear: { service: "north" } }; });
  await saved(p);
  expect([said(p), buttons(p)]).toEqual(["Saved", ["Undo"]]);
});

