import { afterEach, expect, test } from "bun:test";
import { VOICE_MODELS } from "@agentic/contracts";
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
const stateOf = (p: VoicePageUnderTest, id: string) => row(p, id)?.querySelector<HTMLElement>("[data-load]")?.dataset["load"];
const control = (p: VoicePageUnderTest, id: string) => p.named(`load model ${id}`) as HTMLButtonElement;

test("the list can be opened from another page on the kind that was asked for", async () => {
  const p = await open();
  p.live.browse("tts");
  await settle();
  expect([p.opened(), p.library().querySelector<HTMLInputElement>('[name="voice-library"]:checked')?.value]).toEqual([1, "tts"]);
});

const ids = (p: VoicePageUnderTest) => [...p.library().querySelectorAll<HTMLElement>("[data-model]")].map((x) => x.dataset["model"]);
const line = (p: VoicePageUnderTest, id: string) => row(p, id)?.querySelector(".hint")?.textContent;

test("Get more voice models lists the catalogue, listening and speaking apart, with size, state and languages; what macOS has is not offered", async () => {
  const p = await open({ states: { [EAR]: here(1615) }, voice: { tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } } });
  expect(ids(p)).toEqual(["parakeet-tdt-0.6b-v3-uk", "engine-parakeet", "parakeet-tdt-0.6b-v3", EAR]);
  expect([stateOf(p, EAR), row(p, EAR)?.textContent?.includes("1.6 GB"), line(p, EAR), line(p, "engine-parakeet")]).toEqual(["here", true, "All 40 languages", "9 languages, yours included"]);
  expect([control(p, "parakeet-tdt-0.6b-v3").textContent, control(p, "parakeet-tdt-0.6b-v3").disabled]).toEqual(["Download", false]);
  await p.pick("voice-library", "tts");
  expect(ids(p)).toEqual(["holos-uk", "kokoro-en", "qwen3-tts-ru", "zonos3-mini", "pokka"]);
  expect([line(p, "kokoro-en"), line(p, "qwen3-tts-ru")]).toEqual(["English. Ukrainian not listed", "10 languages. Ukrainian not listed"]);
});

test("search finds a model by its name and by a language, in English or its own name; the filter keeps those that know all your languages", async () => {
  const p = await open({ voice: { tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } } });
  await p.pick("voice-library", "tts");
  await p.type("voice-search", "holos");
  expect(ids(p)).toEqual(["holos-uk"]);
  await p.type("voice-search", "Українська");
  expect(ids(p)).toEqual(["holos-uk", "zonos3-mini", "pokka"]);
  expect(document.activeElement).toBe(p.named("voice-search"));
  await p.click("voice-mine");
  expect([p.named("voice-mine").textContent, ids(p)]).toEqual(["Knows English and Ukrainian", ["zonos3-mini", "pokka"]]);
  await p.type("voice-search", "teapot");
  expect([ids(p), p.library().querySelector('[data-note="none"]')?.textContent]).toEqual([[], "No model fits. Try another word."]);
  p.live.left();
  p.live.browse("tts");
  expect([(p.named("voice-search") as HTMLInputElement).value, ids(p).length]).toEqual(["", 5]);
});

test("notes the catalogue keeps for its makers are not on any page; the licence of every model is", async () => {
  const p = await open({ states: Object.fromEntries(VOICE_MODELS.filter((m) => m.sizeMb > 0).map((m) => [m.id, here(1)])) });
  for (const stage of ["stt", "tts"] as const) {
    await p.pick("voice-library", stage);
    const models = VOICE_MODELS.filter((m) => m.stage === stage);
    const notes = models.flatMap(({ note }) => note ?? []);
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) expect(p.host.textContent).not.toContain(note);
    const said = p.library().querySelector(".v-credits")?.textContent;
    for (const m of models.filter((x) => x.sizeMb > 0)) expect(said).toContain(m.label);
    for (const m of models.filter((x) => x.sizeMb > 0)) expect(said).toContain(m.license);
  }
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
  expect([p.load(`model ${EAR}`)?.textContent, p.has(`load model ${EAR}`)]).toEqual(["In useIn use Choose another model before you delete it", false]);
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

test("a check that overtakes a refused download does not swallow the refusal, and it goes away once the model is on its way", async () => {
  const replies: ((r: Response) => void)[] = [];
  const store = createVoiceModels({ api: bare(() => new Promise((resolve) => replies.push(resolve))), onChange: () => undefined, setTimer: () => 0, clearTimer: () => undefined });
  const asked = store.download(["kokoro-en"]);
  const check = async (state: ModelState): Promise<void> => {
    const done = store.refresh();
    replies.at(-1)!(json(200, viewWith({ "kokoro-en": state })));
    await done;
  };
  await check({ state: "missing", bytes: 0 });
  replies[0]!(json(409, { error: "busy", detail: "No room on this disk." }));
  await asked;
  await check({ state: "missing", bytes: 0 });
  expect(store.note()).toBe("No room on this disk.");
  await check({ state: "queued", bytes: 0 });
  expect(store.note()).toBe("");
  store.destroy();
});
