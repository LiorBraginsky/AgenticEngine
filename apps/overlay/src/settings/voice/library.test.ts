import { afterEach, expect, test } from "bun:test";
import { answer, asked } from "../../ui/ask/ask.test-util.js";
import { loadVoiceModels, requestVoiceDownload, type SettingsApiDeps } from "../api.js";
import { sampleView } from "../fixtures.test-util.js";
import type { ModelState, VoiceModelsView } from "../types.js";
import { createVoiceModels } from "./models-store.js";
import { closePages, json, openVoice, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const EAR = "whisper-large-v3-turbo";
const here = (mb: number): ModelState => ({ state: "installed", bytes: mb * 1e6 });
const open = (o: OpenOptions = {}) => openVoice(o);
const row = (p: VoicePageUnderTest, id: string) => p.library().querySelector<HTMLElement>(`[data-model="${id}"]`);
const mark = (p: VoicePageUnderTest, id: string): [string | null, boolean] | null => {
  const found = row(p, id)?.querySelector<HTMLElement>(".ds-badge:not([hidden])");
  return found ? [found.textContent, found.classList.contains("ds-badge-accent") && found.querySelector("svg") !== null] : null;
};
const stateOf = (p: VoicePageUnderTest, id: string) => row(p, id)?.querySelector<HTMLElement>("[data-load]")?.dataset["load"];
const control = (p: VoicePageUnderTest, id: string) => p.named(`load model ${id}`) as HTMLButtonElement;

test("the list can be opened from another page on the kind that was asked for", async () => {
  const p = await open();
  p.live.browse("tts");
  await settle();
  expect([p.opened(), p.library().querySelector<HTMLInputElement>('[name="voice-library"]:checked')?.value]).toEqual([1, "tts"]);
});

test("All voice models lists listening and speaking models apart, with size, state and what is in use", async () => {
  const p = await open({ states: { [EAR]: here(1615) }, view: { inUse: [EAR, "kokoro-en"] } });
  const ids = () => [...p.library().querySelectorAll<HTMLElement>("[data-model]")].map((x) => x.dataset["model"]);
  expect(ids()).toEqual(["parakeet-tdt-0.6b-v3-uk", "engine-parakeet", "parakeet-tdt-0.6b-v3", EAR]);
  expect(stateOf(p, EAR)).toBe("here");
  expect(mark(p, EAR)).toEqual(["In use: English", true]);
  expect(row(p, EAR)?.textContent).toContain("1.6 GB");
  expect([control(p, "parakeet-tdt-0.6b-v3").textContent, control(p, "parakeet-tdt-0.6b-v3").disabled]).toEqual(["Download", false]);
  await p.pick("voice-library", "tts");
  expect(ids()).toContain("macos-say");
  expect(stateOf(p, "macos-say")).toBe("builtin");
  expect(mark(p, "kokoro-en")).toEqual(["Chosen, not downloaded", false]);
  expect(mark(p, "pokka")).toBeNull();
});

test("a chosen model stands out and names its languages; the voice that only stands in stays quiet", async () => {
  const p = await open({
    voice: { mode: "manual", stt: EAR, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "pokka" } } },
    states: { [EAR]: here(1615), "kokoro-en": here(345), pokka: here(497) },
    view: { inUse: [EAR, "kokoro-en", "pokka", "macos-say"] },
  });
  expect(mark(p, EAR)).toEqual(["In use: English and Ukrainian", true]);
  expect(mark(p, "engine-parakeet")).toBeNull();
  await p.pick("voice-library", "tts");
  expect([mark(p, "kokoro-en"), mark(p, "pokka"), mark(p, "macos-say")]).toEqual([["In use: English", true], ["In use: Ukrainian", true], ["Stands in", false]]);
});

test("a choice the engine refused leaves the mark on the voice that still speaks", async () => {
  const p = await open({
    voice: { mode: "manual", stt: EAR, tts: { default: "macos-say", languages: { en: "pokka" } } },
    states: { "kokoro-en": here(345), pokka: here(497) },
    view: { inUse: [EAR, "pokka", "macos-say"] },
    refuseSave: () => true,
  });
  await p.choose("speak en", "kokoro-en");
  await p.pick("voice-library", "tts");
  expect([mark(p, "pokka"), mark(p, "kokoro-en"), mark(p, "macos-say")]).toEqual([["In use", true], null, ["Stands in", false]]);
});

test("in Easy the marks follow the ready set, not the models chosen in Manual", async () => {
  const p = await open({
    voice: { mode: "easy", stt: "engine-parakeet", tts: { default: "macos-say", languages: { en: "kokoro-en" } } },
    states: { [EAR]: here(1615), pokka: here(497) },
    view: { inUse: [EAR, "pokka", "macos-say"] },
  });
  expect([mark(p, EAR), mark(p, "engine-parakeet")]).toEqual([["In use: English", true], null]);
  await p.pick("voice-library", "tts");
  expect([mark(p, "pokka"), mark(p, "kokoro-en")]).toEqual([["In use: English", true], null]);
});

test("Download posts the id, shows progress, polls while busy, stops polling when done", async () => {
  const p = await open();
  expect(p.timers).toHaveLength(0);
  p.set({ [EAR]: { state: "downloading", bytes: 400e6 } });
  await p.click(`load model ${EAR}`);
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: EAR } }]);
  expect(stateOf(p, EAR)).toBe("going");
  expect(row(p, EAR)?.querySelector("progress")?.value).toBe(400);
  expect(row(p, EAR)?.textContent).toContain("0.4 of 1.6 GB");
  expect(p.timers).toHaveLength(1);
  p.set({ [EAR]: here(1615) });
  await p.tick();
  expect(stateOf(p, EAR)).toBe("here");
  expect(p.timers).toHaveLength(0);
});

test("a failed download shows its reason and Try again", async () => {
  const p = await open({ states: { [EAR]: { state: "failed", bytes: 0, detail: "uv is not installed (brew install uv)" } } });
  expect(row(p, EAR)?.querySelector(".error")?.textContent).toBe("uv is not installed (brew install uv)");
  expect(control(p, EAR).textContent).toBe("Try again");
});

test("without downloads (not macOS) the buttons are disabled and the page says why", async () => {
  const p = await open({ view: { canDownload: false } });
  expect(control(p, EAR).disabled).toBe(true);
  expect(p.library().textContent).toContain("Downloads are available on macOS only.");
});

test("an unreachable engine and a refused request are shown, not thrown", async () => {
  const p = await open({ answer: () => json(409, { error: "busy", detail: "Engine is still downloading it" }) });
  await p.click(`load model ${EAR}`);
  expect(p.library().querySelector('[data-note="voice-problem"]')?.textContent).toBe("Engine is still downloading it");
  p.setUp(false);
  p.live.refresh();
  await settle();
  expect(p.library().querySelector('[data-note="voice-problem"]')?.textContent).toBe("Engine unreachable. Is it running?");
});

test("destroy clears the poll timer", async () => {
  const p = await open({ states: { "kokoro-en": { state: "queued", bytes: 0 } } });
  expect(p.timers).toHaveLength(1);
  p.live.destroy();
  expect(p.timers).toHaveLength(0);
});

test("polling stops after repeated failures and resumes on the next refresh", async () => {
  const p = await open({ states: { "kokoro-en": { state: "downloading", bytes: 0 } } });
  p.setUp(false);
  for (let i = 0; i < 5; i++) await p.tick();
  expect(p.timers).toHaveLength(0);
  p.setUp(true);
  p.live.refresh();
  await settle();
  expect(p.timers).toHaveLength(1);
});

test("a model in use has no Delete and says why; another one asks first and then only it is removed", async () => {
  const view = { inUse: [EAR] };
  const p = await open({ states: { [EAR]: here(1615) }, view, voice: { mode: "manual", stt: "engine-parakeet" } });
  expect([p.load(`model ${EAR}`)?.textContent, p.has(`load model ${EAR}`)]).toEqual(["In use. Choose another model before you delete it", false]);
  view.inUse = [];
  p.live.refresh();
  await settle();
  await p.click(`load model ${EAR}`);
  expect([asked(), p.posts]).toEqual(["Nothing you chose uses it. This frees 1.6 GB.", []]);
  p.set({});
  answer("Delete");
  await settle();
  expect(p.posts).toEqual([{ path: "/settings/voice-models/remove", body: { model: EAR } }]);
  expect(stateOf(p, EAR)).toBe("missing");
});

test("a voice being tried again keeps the polling on until it speaks", async () => {
  const f = { lang: "en", model: "kokoro-en", fallback: "macos-say", why: "OSError", during: "loading" as const, trying: true };
  const view: Partial<VoiceModelsView> = { fallbacks: [f] };
  const p = await open({ view });
  expect(p.timers).toHaveLength(1);
  view.fallbacks = [];
  await p.tick();
  expect(p.timers).toHaveLength(0);
});

const bare = (fetchFn: SettingsApiDeps["fetchFn"]): SettingsApiDeps => ({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 });
const viewWith = (states: VoiceModelsView["states"]): VoiceModelsView => ({ canDownload: true, inUse: [], models: sampleView().catalog.voiceModels, helpers: [], states });

test("api: a body that is not a models view reads as unreachable; 401 as unauthorized", async () => {
  expect((await loadVoiceModels(bare(async () => json(200, { nope: 1 })))).kind).toBe("unreachable");
  expect((await requestVoiceDownload(bare(async () => json(401, {})), "kokoro-en")).kind).toBe("unauthorized");
});

test("a slow older reply never overwrites a newer one", async () => {
  const replies: ((r: Response) => void)[] = [];
  const store = createVoiceModels({ api: bare(() => new Promise((resolve) => replies.push(resolve))), onChange: () => undefined });
  const first = store.refresh();
  const second = store.refresh();
  replies[1]!(json(200, viewWith({ "kokoro-en": { state: "installed", bytes: 1 } })));
  await second;
  replies[0]!(json(200, viewWith({})));
  await first;
  expect(store.view()?.states["kokoro-en"]?.state).toBe("installed");
  store.destroy();
});
