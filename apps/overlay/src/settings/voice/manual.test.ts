import { afterEach, expect, test } from "bun:test";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { closePages, openVoice, picks, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const rows = (p: VoicePageUnderTest) => [...p.main().querySelectorAll<HTMLElement>("[data-language]")].map((r) => r.dataset["language"]);
const offers = (p: VoicePageUnderTest) => [...p.main().querySelectorAll<HTMLElement>("[data-add]")].map((r) => r.dataset["add"]);
const tile = (p: VoicePageUnderTest, key: string) => p.main().querySelector(`[data-tile="${key}"] .v-item-title`)?.textContent;
const recommended = (p: VoicePageUnderTest) => [...p.main().querySelectorAll<HTMLElement>("[data-pick]")].filter((x) => x.textContent?.includes("Recommended")).map((x) => x.dataset["pick"]);

test("Automatic and English stand alone and cannot be removed until the user adds a language", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  expect(rows(p)).toEqual(["auto", "en"]);
  expect(p.main().querySelector("[data-remove-voice]")).toBeNull();
  await p.click("add-language");
  expect(document.activeElement).toBe(p.named("find-language"));
  expect([...offers(p)].sort()).toEqual(VOICE_LANGUAGES.filter((l) => l !== "en").sort());
  expect(offers(p)[0]).toBe("ar");
});

test("a language is found by its English or its own name, added with its voice, and its voice downloads", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  await p.click("add-language");
  await p.type("find-language", "klingon");
  expect(p.main().querySelector(".v-find")?.textContent).toContain("No language with this name. Engine speaks 40 languages.");
  await p.type("find-language", "espanol");
  expect(offers(p)).toEqual(["es"]);
  await p.type("find-language", "Україн");
  expect(offers(p)).toEqual(["uk"]);
  expect(document.activeElement).toBe(p.named("find-language"));
  p.named("find-language").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await p.c.flush();
  expect(p.voice().tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } });
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "holos-uk" } }]);
  expect(rows(p)).toEqual(["auto", "en", "uk"]);
  expect(p.has("find-language")).toBe(false);
});

test("removing a language takes its voice and its listening model, and nothing else", async () => {
  const p = await openVoice({ voice: { mode: "manual", listen: { uk: "parakeet-tdt-0.6b-v3-uk", en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk", pl: "macos-say" } } } });
  expect(rows(p)).toEqual(["auto", "en", "pl", "uk"]);
  p.main().querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  await p.c.flush();
  expect(p.voice()).toMatchObject({ listen: { en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "kokoro-en", pl: "macos-say" } } });
  expect(p.voice().tts.languages).not.toHaveProperty("uk");
  expect(p.voice().listen).toEqual({ en: "parakeet-tdt-0.6b-v3" });
  expect(document.activeElement).toBe(p.named("add-language"));
});

test("a tile offers only voices that speak its language, and picking one sets that language only", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  await p.click("menu speak uk");
  expect(picks(p)).toEqual(["holos-uk", "macos-say", "zonos3-mini", "pokka", "all-models"]);
  await p.click("pick zonos3-mini");
  await p.c.flush();
  expect(p.voice().tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en", uk: "zonos3-mini" } });
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "zonos3-mini" } }]);
  expect(document.activeElement).toBe(p.named("menu speak uk"));
  expect(p.main().querySelector('[data-note="downloads"]')?.textContent).toBe("A model you pick here downloads right away.");
});

test("a language's own listening model is saved for it, and the same model as Automatic means no entry", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  expect(p.voice()).not.toHaveProperty("listen");
  await p.choose("listen uk", "parakeet-tdt-0.6b-v3-uk");
  expect(p.voice()).toMatchObject({ stt: "whisper-large-v3-turbo", listen: { uk: "parakeet-tdt-0.6b-v3-uk" } });
  expect(p.main().querySelector('[data-note="heard-twice"]')?.textContent).toStartWith("Ukrainian has a different listening model.");
  await p.choose("listen uk", "whisper-large-v3-turbo");
  expect(p.voice()).not.toHaveProperty("listen");
  await p.choose("listen uk", "parakeet-tdt-0.6b-v3-uk");
  await p.choose("listen auto", "parakeet-tdt-0.6b-v3-uk");
  expect(p.voice().stt).toBe("parakeet-tdt-0.6b-v3-uk");
  expect(p.voice()).not.toHaveProperty("listen");
});

test("picking the recommended models by hand stays in Manual", async () => {
  const p = await openVoice({ voice: { stt: "parakeet-tdt-0.6b-v3" } });
  await p.choose("listen auto", "whisper-large-v3-turbo");
  expect(p.voice()).toMatchObject({ mode: "manual", stt: "whisper-large-v3-turbo" });
  expect(rows(p)).toEqual(["auto", "en"]);
});

test("Automatic listens: the fine-tune for one language appears only once that language is added", async () => {
  const voice = { mode: "manual" as const, stt: "parakeet-tdt-0.6b-v3" };
  const p = await openVoice({ voice });
  await p.click("menu listen auto");
  expect(picks(p)).toEqual(["whisper-large-v3-turbo", "engine-parakeet", "parakeet-tdt-0.6b-v3", "all-models"]);
  const added = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } });
  await added.click("menu listen auto");
  expect(picks(added)).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3-uk", "engine-parakeet", "parakeet-tdt-0.6b-v3", "all-models"]);
  expect(tile(added, "listen auto")).toContain("Parakeet");
  await added.click("menu listen uk");
  expect(recommended(added)).toHaveLength(1);
});

test("Automatic names the added language it does not hear and offers the model that does", async () => {
  const voice = { mode: "manual" as const, stt: "parakeet-tdt-0.6b-v3" };
  const heard = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", de: "macos-say" } } } });
  expect(heard.main().querySelector('[data-note="unheard"]')).toBeNull();
  const p = await openVoice({ voice: { ...voice, tts: { default: "macos-say", languages: { en: "kokoro-en", ja: "macos-say" } } } });
  const note = p.main().querySelector<HTMLElement>('[data-note="unheard"]')!;
  expect(note.textContent).toContain("does not know Japanese, so Engine may not notice when you speak it.");
  note.querySelector("button")!.click();
  await p.c.flush();
  expect(p.voice().stt).toBe("whisper-large-v3-turbo");
});

test("a menu closes on Escape and on a press outside, and its last item opens All voice models", async () => {
  const p = await openVoice({ voice: { mode: "manual" } });
  await p.click("menu speak en");
  document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(p.main().querySelector("[data-popover]")).toBeNull();
  expect(document.activeElement).toBe(p.named("menu speak en"));
  await p.click("menu speak en");
  const button = p.named("menu speak en");
  p.main().querySelector(".v-stage")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  expect(p.main().querySelector("[data-popover]")).toBeNull();
  expect(p.named("menu speak en")).toBe(button);
  await p.click("menu speak en");
  await p.click("pick all-models");
  expect(p.opened()).toBe(1);
});
