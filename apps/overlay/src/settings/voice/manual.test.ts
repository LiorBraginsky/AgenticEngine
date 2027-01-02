import { afterEach, expect, test } from "bun:test";
import { VOICE_LANGUAGES, VOICE_MODELS } from "@agentic/contracts";
import { pointsIn } from "../../ui/tooltip/tooltip.test-util.js";
import { neededModels } from "./choices.js";
import { closePages, openVoice, picks, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const rows = (p: VoicePageUnderTest) => [...p.languages().querySelectorAll<HTMLElement>("[data-language]")].map((r) => r.dataset["language"]);
const notes = (p: VoicePageUnderTest) => pointsIn(p.languages().querySelector('[data-note="languages"]')).map((x) => x.text);
const tile = (p: VoicePageUnderTest, key: string) => p.languages().querySelector(`[data-tile="${key}"] .dd-value`)?.textContent;
const recommended = (p: VoicePageUnderTest) => [...p.languages().querySelectorAll<HTMLElement>("[data-pick]")].filter((x) => x.textContent?.includes("Good first choice")).map((x) => x.dataset["pick"]);

test("English stands alone and cannot be removed until the user adds a language", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  expect(rows(p)).toEqual(["en"]);
  expect(p.languages().querySelector("[data-remove-voice]")).toBeNull();
  await p.click("add-language");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Find a language");
  expect([...picks(p)].sort()).toEqual(VOICE_LANGUAGES.filter((l) => l !== "en").sort());
  expect(picks(p)[0]).toBe("ar");
});

test("a language is found by its English or its own name, added with its voice, and its voice downloads", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  await p.click("add-language");
  await p.find("klingon");
  expect(p.openList()?.textContent).toContain("No language with this name. Engine speaks 40 languages.");
  await p.find("espanol");
  expect(picks(p)).toEqual(["es"]);
  await p.find("Україн");
  expect(picks(p)).toEqual(["uk"]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Find a language");
  await p.key("Enter");
  await p.c.flush();
  expect(p.voice().tts).toEqual({ default: "macos-say", languages: { en: "pokka", uk: "pokka" } });
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "pokka" } }]);
  expect(rows(p)).toEqual(["en", "uk"]);
  expect(p.openList()).toBeNull();
});

test("removing a language takes its voice and its listening model, and nothing else", async () => {
  const p = await openVoice({ voice: { mode: "manual", listen: { uk: "parakeet-tdt-0.6b-v3-uk", en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk", pl: "macos-say" } } } });
  expect(rows(p)).toEqual(["en", "pl", "uk"]);
  p.languages().querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  await p.c.flush();
  expect(p.voice()).toMatchObject({ listen: { en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "kokoro-en", pl: "macos-say" } } });
  expect(p.voice().tts.languages).not.toHaveProperty("uk");
  expect(p.voice().listen).toEqual({ en: "parakeet-tdt-0.6b-v3" });
  expect(document.activeElement).toBe(p.named("add-language"));
});

test("a tile offers only voices that speak its language, and picking one sets that language only", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  await p.click("menu speak uk");
  expect(picks(p)).toEqual(["pokka", "holos-uk", "macos-say", "zonos3-mini", "all-models"]);
  await p.click("pick zonos3-mini");
  await p.c.flush();
  expect(p.voice().tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en", uk: "zonos3-mini" } });
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "zonos3-mini" } }]);
  expect(document.activeElement).toBe(p.named("menu speak uk"));
  expect(notes(p)).toContain("A model you pick here downloads right away. To delete the one in use, pick another first.");
});

test("a voice Engine no longer offers is in the list only when it is on this Mac; chosen and absent, it says so and has nothing to press", async () => {
  const on = (uk: string) => ({ mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk } } }) as const;
  const without = await openVoice({ voice: on("pokka") });
  await without.click("menu speak uk");
  expect(picks(without)).toEqual(["pokka", "macos-say", "zonos3-mini", "all-models"]);
  const withIt = await openVoice({ voice: on("pokka"), states: { "holos-uk": { state: "installed", bytes: 540e6 } } });
  await withIt.click("menu speak uk");
  expect(picks(withIt)).toEqual(["pokka", "holos-uk", "macos-say", "zonos3-mini", "all-models"]);
  const gone = await openVoice({ voice: on("holos-uk") });
  const load = gone.languages().querySelector('[data-of="speak uk"]');
  expect([load?.textContent, load?.querySelector("button")]).toEqual(["No longer offered", null]);
});

test("a language's own listening model is saved for it, and the model that hears first means no entry", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  expect(p.voice()).not.toHaveProperty("listen");
  await p.choose("listen uk", "parakeet-tdt-0.6b-v3-uk");
  expect(p.voice()).toMatchObject({ stt: "whisper-large-v3-turbo", listen: { uk: "parakeet-tdt-0.6b-v3-uk" } });
  expect(p.languages().querySelector('[data-note="heard-twice"]')?.textContent).toStartWith("Ukrainian has a different listening model.");
  await p.choose("listen uk", "whisper-large-v3-turbo");
  expect(p.voice()).not.toHaveProperty("listen");
  await p.choose("listen uk", "parakeet-tdt-0.6b-v3-uk");
  await p.choose("listen en", "parakeet-tdt-0.6b-v3");
  expect(p.voice()).toMatchObject({ stt: "parakeet-tdt-0.6b-v3", listen: { uk: "parakeet-tdt-0.6b-v3-uk" } });
  await p.choose("listen uk", "parakeet-tdt-0.6b-v3");
  expect(p.voice().stt).toBe("parakeet-tdt-0.6b-v3");
  expect(p.voice()).not.toHaveProperty("listen");
});

test("picking the recommended models by hand stays in Manual", async () => {
  const p = await openVoice({ voice: { stt: "parakeet-tdt-0.6b-v3" } });
  await p.choose("listen en", "whisper-large-v3-turbo");
  expect(p.voice()).toMatchObject({ mode: "manual", stt: "whisper-large-v3-turbo" });
  expect(rows(p)).toEqual(["en"]);
});

test("the fine-tune for one language is offered only to that language", async () => {
  const voice = { mode: "manual" as const, stt: "parakeet-tdt-0.6b-v3" };
  const p = await openVoice({ voice });
  await p.click("menu listen en");
  expect(picks(p)).toEqual(["whisper-large-v3-turbo", "engine-parakeet", "parakeet-tdt-0.6b-v3", "all-models"]);
  const added = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  await added.click("menu listen uk");
  expect(picks(added)).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3-uk", "engine-parakeet", "parakeet-tdt-0.6b-v3", "all-models"]);
  expect(tile(added, "listen uk")).toContain("Parakeet");
  expect(recommended(added)).toHaveLength(1);
});

test("a language the first model does not know is named, with the model that does", async () => {
  const voice = { mode: "manual" as const, stt: "parakeet-tdt-0.6b-v3" };
  const heard = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", de: "macos-say" } } } });
  expect(heard.languages().querySelector('[data-note="unheard"]')).toBeNull();
  const p = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", ja: "macos-say" } } } });
  const note = p.languages().querySelector<HTMLElement>('[data-note="unheard"]')!;
  expect(note.textContent).toContain("hears you first and does not know Japanese, so Engine may not notice when you speak it.");
  note.querySelector("button")!.click();
  await p.c.flush();
  expect(p.voice().stt).toBe("whisper-large-v3-turbo");
});

test("an added language is heard by a chosen model that knows it, never by one that left the table", async () => {
  const p = await openVoice({ voice: { mode: "manual", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "pokka", de: "pokka" } } } });
  await p.choose("listen en", "whisper-large-v3-turbo");
  expect(p.voice()).toMatchObject({ stt: "parakeet-tdt-0.6b-v3", listen: { en: "whisper-large-v3-turbo" } });
  const add = async (name: string): Promise<void> => { await p.click("add-language"); await p.find(name); p.pickRow(picks(p)[0]!).click(); await p.c.flush(); };
  await add("Japanese");
  expect(p.voice()).toMatchObject({ stt: "whisper-large-v3-turbo", listen: { de: "parakeet-tdt-0.6b-v3" } });
  p.languages().querySelector<HTMLElement>('[data-remove-voice="de"]')!.click();
  await p.c.flush();
  expect(p.voice()).not.toHaveProperty("listen");
});

test("a saved model that does not know its language is named, with the one that hears instead", async () => {
  const p = await openVoice({ voice: { mode: "manual", stt: "parakeet-tdt-0.6b-v3", listen: { en: "whisper-large-v3-turbo" }, tts: { default: "macos-say", languages: { en: "pokka", ja: "macos-say" } } } });
  expect(p.languages().querySelector('[data-note="unfit"]')?.textContent).toMatch(/^The listening model of Japanese does not know that language, so Whisper/);
  expect(p.languages().querySelector('[data-note="heard-twice"]')).toBeNull();
  expect(neededModels(p.voice(), "manual").hear).toEqual(["whisper-large-v3-turbo"]);
});

test("a saved Automatic choice shows as the model of every language it served, and its voice for other languages is gone", async () => {
  const p = await openVoice({ voice: { mode: "manual", stt: "parakeet-tdt-0.6b-v3", listen: { uk: "parakeet-tdt-0.6b-v3-uk" }, tts: { default: "zonos3-mini", languages: { en: "pokka", uk: "pokka", pl: "macos-say" } } } });
  const label = (id: string) => VOICE_MODELS.find((m) => m.id === id)?.label;
  expect(["en", "pl", "uk"].map((l) => tile(p, `listen ${l}`))).toEqual([label("parakeet-tdt-0.6b-v3"), label("parakeet-tdt-0.6b-v3"), label("parakeet-tdt-0.6b-v3-uk")]);
  expect(p.languages().querySelector(".v-table")?.textContent).not.toMatch(/Automatic|ZONOS/);
  expect(notes(p).join(" ")).toContain("the voice you are talking with says it when it can");
});

test("a menu closes on Escape and on a press outside, and its last item opens Get more voice models", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  await p.click("menu speak en");
  document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(p.openList()).toBeNull();
  expect(document.activeElement).toBe(p.named("menu speak en"));
  await p.click("menu speak en");
  const button = p.named("menu speak en");
  p.main().querySelector(".v-stage")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  expect(p.openList()).toBeNull();
  expect(p.named("menu speak en")).toBe(button);
  await p.click("menu speak en");
  await p.click("pick all-models");
  expect(p.opened()).toBe(1);
});

test("the note of a model follows its download while the list is open, and the keyboard stays where it was", async () => {
  const p = await openVoice({ voice: { mode: "manual" }, states: { "zonos3-mini": { state: "downloading", bytes: 1e6 } } });
  await p.click("menu speak en");
  const list = p.openList();
  const note = () => p.pickRow("zonos3-mini").querySelector(".dd-note")?.textContent;
  await p.key("End");
  expect([note(), p.atKeyboard()]).toEqual(["Downloading", "Get more voice models…"]);
  p.set({ "zonos3-mini": { state: "installed", bytes: 1e6 } });
  await p.tick();
  expect([note(), p.atKeyboard(), p.openList()]).toEqual(["Downloaded", "Get more voice models…", list]);
});

test("only one list is open at a time, and removing its language closes it", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } } });
  await p.click("menu listen uk");
  await p.click("menu speak uk");
  expect(p.host.querySelectorAll(".dd-panel[data-open]")).toHaveLength(1);
  p.languages().querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  await p.c.flush();
  expect(p.openList()).toBeNull();
  await p.click("add-language");
  expect([picks(p).length, document.activeElement?.getAttribute("aria-label")]).toEqual([VOICE_LANGUAGES.length - 1, "Find a language"]);
  await p.key("Escape");
  expect(document.activeElement).toBe(p.named("add-language"));
});
