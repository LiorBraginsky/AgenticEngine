import { expect, test } from "bun:test";
import { renderOnboarding, type OnboardingResult } from "./onboarding.js";
import { RECOMMENDED_STT, type VoiceChoice } from "./language.js";
import type { VoiceModelsApi } from "./language-step.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import type { VoiceModelsResult } from "../settings/api.js";
import type { ModelState, VoiceModelsView } from "../settings/types.js";
import { VOICE_LANGUAGES, VOICE_MODELS } from "../../../daemon/domains/settings/catalog.js";

const MB = 1_000_000;
const init = { presence: DEFAULT_PRESENCE };

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}
const click = (host: HTMLElement, sel: string): void => host.querySelector<HTMLElement>(sel)!.click();
const toLanguages = (host: HTMLElement): void => { click(host, ".ob-next"); click(host, ".ob-next"); };
const rows = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLElement>(".ob-vrow")].map((r) => r.dataset["row"] ?? "");
const modelText = (host: HTMLElement, row: string): string | null | undefined => host.querySelector(`.ob-vrow[data-row="${row}"] .ob-vmodel`)?.textContent;
const stateOf = (host: HTMLElement, row: string): HTMLElement => host.querySelector<HTMLElement>(`.ob-vrow[data-row="${row}"] .ob-vstate`)!;
const tilesOf = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLElement>(".ob-tile")].map((t) => t.dataset["language"] ?? "");
const box = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>(".ob-dlbox")!;
const pickModel = (host: HTMLElement, row: string, id: string): void => {
  click(host, `.ob-vrow[data-row="${row}"] .ob-change`);
  click(host, `.ob-menu[data-pick="${row}"] .ob-menuitem[data-model="${id}"]`);
};
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function library(states: Record<string, ModelState> = {}, canDownload = true) {
  const models = VOICE_MODELS.map(({ source, ...m }) => ({ ...m, languages: [...m.languages], ...(source ? { source: { repo: source.repo } } : {}) }));
  const view: VoiceModelsView = {
    canDownload,
    inUse: [],
    models,
    helpers: [
      { id: "silero-vad", label: "Silero VAD", sizeMb: 2, license: "MIT" },
      { id: "smart-turn-v3", label: "Smart Turn", sizeMb: 32, license: "BSD" },
    ],
    states: {
      ...Object.fromEntries(models.map((m) => [m.id, m.source ? { state: "missing", bytes: 0 } : { state: "builtin" }] as [string, ModelState])),
      "silero-vad": { state: "installed", bytes: 1 },
      "smart-turn-v3": { state: "installed", bytes: 1 },
      ...states,
    },
  };
  const asked: string[] = [];
  const stopped: string[] = [];
  const timers: (() => void)[] = [];
  let loads = 0;
  let answer: () => VoiceModelsResult = () => ({ kind: "ok", view });
  const api: VoiceModelsApi = {
    load: () => { loads += 1; return Promise.resolve(answer()); },
    download: (id) => {
      asked.push(id);
      view.states[id] = { state: "downloading", bytes: 0 };
      return Promise.resolve(answer());
    },
    stop: (id) => {
      stopped.push(id);
      view.states[id] = { state: "missing", bytes: 0 };
      return Promise.resolve(answer());
    },
    setTimer: (fn) => { timers.push(fn); return fn; },
    clearTimer: (id) => { const i = timers.indexOf(id as () => void); if (i >= 0) timers.splice(i, 1); },
  };
  return {
    api, view, asked, stopped, timers,
    loads: () => loads,
    setAnswer: (a: () => VoiceModelsResult) => { answer = a; },
    tick: async (): Promise<void> => { timers.shift()?.(); await settle(); },
  };
}

test("English is the only language at first, and the only tile; each model row names its model and size from the Engine", async () => {
  const host = makeHost();
  const lib = library();
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  expect(tilesOf(host)).toEqual(["en"]);
  expect(host.querySelector(".ob-add")).not.toBeNull();
  expect(rows(host)).toEqual(["stt", "en"]);
  expect(host.querySelector<HTMLElement>(".ob-vrows")!.hidden).toBe(true);
  expect(modelText(host, "en")).toBe("kokoro-en");
  expect(host.querySelector<HTMLButtonElement>('.ob-vrow[data-row="en"] .ob-change')!.disabled).toBe(true);
  expect(host.querySelector(".ob-dlall")).toBeNull();
  await settle();
  const en = lib.view.models.find((m) => m.id === "kokoro-en")!;
  const stt = lib.view.models.find((m) => m.id === RECOMMENDED_STT)!;
  expect(modelText(host, "en")).toBe(en.label);
  expect(modelText(host, "stt")).toBe(stt.label);
  expect(host.querySelector('.ob-vrow[data-row="en"] .ob-vkind')!.textContent).toContain(`${en.sizeMb} MB`);
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vkind')!.textContent).toContain("all languages · 1.6 GB");
  expect(stateOf(host, "en").dataset["state"]).toBe("missing");
  expect(stateOf(host, "en").textContent).toBe("Download");
  expect(box(host).dataset["state"]).toBe("missing");
  expect(box(host).textContent).toContain("My voice for English");
  expect(box(host).textContent).toContain("2.0 GB");
  expect(box(host).querySelector(".ob-dlall")!.textContent).toBe("Download now");
  expect(host.querySelector<HTMLButtonElement>('.ob-vrow[data-row="stt"] .ob-change')!.disabled).toBe(false);
  click(host, ".ob-choose");
  expect(host.querySelector<HTMLElement>(".ob-vrows")!.hidden).toBe(false);
  expect(host.querySelector(".ob-remove")).toBeNull();
  expect(lib.timers.length).toBe(0);
});

test("Add language lists the other languages in alphabetical order and adds a tile with that language's own voice; Remove takes it away again", async () => {
  const host = makeHost();
  const lib = library();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; } });
  toLanguages(host);
  await settle();
  expect(host.querySelector(".ob-addlang")).toBeNull();
  click(host, ".ob-add");
  const listed = [...host.querySelectorAll<HTMLElement>(".ob-addlang")];
  expect(listed.map((b) => b.dataset["language"]).sort()).toEqual(VOICE_LANGUAGES.filter((l) => l !== "en").sort());
  const names = listed.map((b) => b.querySelector(".ob-mode-name")!.textContent ?? "");
  expect(names.slice(0, 3)).toEqual(["Arabic", "Bengali", "Bulgarian"]);
  expect(names).toEqual([...names].sort());
  click(host, '.ob-addlang[data-language="uk"]');
  expect(tilesOf(host)).toEqual(["en", "uk"]);
  expect(rows(host)).toEqual(["stt", "en", "uk"]);
  expect(host.querySelector('.ob-vrow[data-row="uk"] .ob-vmodel')!.getAttribute("data-model")).toBe("holos-uk");
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe(RECOMMENDED_STT);
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ru"]');
  expect(tilesOf(host)).toEqual(["en", "uk", "ru"]);
  click(host, '.ob-tile[data-language="ru"] .ob-remove');
  expect(tilesOf(host)).toEqual(["en", "uk"]);
  expect(rows(host)).toEqual(["stt", "en", "uk"]);
  click(host, ".ob-skip");
  expect(done?.voice).toEqual({ languages: ["en", "uk"], voices: { uk: "holos-uk" } });
});

test("a row's menu lists the Engine's models for that row; the pick is what Continue hands over", async () => {
  const host = makeHost();
  const lib = library();
  const early: VoiceChoice[] = [];
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; }, onVoice: (v) => early.push(v) });
  toLanguages(host);
  await settle();
  const items = (row: string): string[] => [...host.querySelectorAll<HTMLElement>(`.ob-menu[data-pick="${row}"] .ob-menuitem[data-model]`)].map((i) => i.dataset["model"] ?? "");
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  expect(host.querySelector<HTMLElement>(".ob-vrows")!.hidden).toBe(false);
  const used = host.querySelector<HTMLElement>('.ob-menu[data-pick="stt"] [aria-checked="true"]')!;
  expect(used.dataset["model"]).toBe("whisper-large-v3-turbo");
  expect(document.activeElement).toBe(used);
  expect(items("stt")).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3"]);
  expect(items("stt")[0]).toBe("whisper-large-v3-turbo");
  click(host, '.ob-menu[data-pick="stt"] .ob-menuitem[data-model="parakeet-tdt-0.6b-v3"]');
  expect(host.querySelector(".ob-menu")).toBeNull();
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe("parakeet-tdt-0.6b-v3");

  click(host, '.ob-vrow[data-row="en"] .ob-change');
  expect(items("en")).toEqual(["kokoro-en", "macos-say", "qwen3-tts-ru"]);
  expect(items("en")[0]).toBe("kokoro-en");
  click(host, '.ob-menu[data-pick="en"] .ob-menuitem[data-model="macos-say"]');
  expect(stateOf(host, "en").textContent).toBe("Built in");

  click(host, ".ob-next");
  const voice: VoiceChoice = { languages: ["en"], stt: "parakeet-tdt-0.6b-v3", voices: { en: "macos-say" } };
  expect(early).toEqual([voice]);
  for (let i = 0; i < 4; i++) click(host, ".ob-next");
  expect(done?.voice).toEqual(voice);
});

test("Continue confirms the languages even untouched, naming no model; Skip on an untouched step hands nothing over", async () => {
  const host = makeHost();
  const early: VoiceChoice[] = [];
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onVoice: (v) => early.push(v) });
  toLanguages(host);
  click(host, ".ob-next");
  expect(early).toEqual([{ languages: ["en"], voices: {} }]);
  click(host, ".ob-skip");
  expect(done?.voice).toEqual(early[0]);

  const skipped = makeHost();
  let r2: OnboardingResult | undefined;
  renderOnboarding(skipped, init, { onDone: (r) => { r2 = r; }, onVoice: () => { throw new Error("nothing was confirmed"); } });
  toLanguages(skipped);
  click(skipped, ".ob-skip");
  expect(r2).toEqual({ pref: DEFAULT_PRESENCE });
});

test("Download now asks the Engine for every missing model of the listed languages, then shows one progress until all are on this Mac", async () => {
  const host = makeHost();
  const lib = library();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; } });
  toLanguages(host);
  await settle();
  const cell = (): HTMLElement => stateOf(host, "stt");
  click(host, ".ob-dlall");
  expect(host.querySelector(".ob-dlall")).toBeNull();
  expect(cell().textContent).toBe("Starting…");
  expect(box(host).dataset["state"]).toBe("busy");
  await settle();
  expect(lib.asked).toEqual(["whisper-large-v3-turbo", "kokoro-en"]);
  expect(cell().dataset["state"]).toBe("downloading");
  expect(lib.timers.length).toBe(1);
  const rowBefore = host.querySelector('.ob-vrow[data-row="stt"]');
  const boxBefore = box(host);
  lib.view.states["whisper-large-v3-turbo"] = { state: "downloading", bytes: 1040 * MB };
  lib.view.states["kokoro-en"] = { state: "installed", bytes: 345 * MB };
  await lib.tick();
  const bar = box(host).querySelector<HTMLProgressElement>("progress")!;
  expect([bar.value, bar.max]).toEqual([1419, 1994]);
  expect(box(host).querySelector(".ob-vnote")!.textContent).toBe("1.4 GB of 2.0 GB");
  expect(cell().textContent).toBe("1.0 GB of 1.6 GB");
  expect(stateOf(host, "en").textContent).toBe("✓ On this Mac");
  expect(host.querySelector('.ob-vrow[data-row="stt"]')).toBe(rowBefore);
  expect(box(host)).toBe(boxBefore);
  lib.view.states["whisper-large-v3-turbo"] = { state: "installed", bytes: 1615 * MB };
  await lib.tick();
  expect(cell().textContent).toBe("✓ On this Mac");
  expect(box(host).dataset["state"]).toBe("ready");
  expect(lib.timers.length).toBe(0);
  click(host, ".ob-skip");
  expect(done?.voice).toEqual({ languages: ["en"], stt: "whisper-large-v3-turbo", voices: { en: "kokoro-en" } });
});

test("the first download also fetches the helpers every conversation needs, when they are missing", async () => {
  const host = makeHost();
  const lib = library({ "silero-vad": { state: "missing", bytes: 0 }, "smart-turn-v3": { state: "missing", bytes: 0 } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["whisper-large-v3-turbo", "kokoro-en", "silero-vad", "smart-turn-v3"]);
});

test("the voice is ready only when its libraries are here too: they are asked for, counted, and hold back the ready line", async () => {
  const host = makeHost();
  const lib = library({
    "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB },
    "kokoro-en": { state: "installed", bytes: 345 * MB },
    "voice-libraries": { state: "missing", bytes: 0 },
  });
  lib.view.helpers.push({ id: "voice-libraries", label: "Voice libraries", sizeMb: 450, license: "various" });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  expect(box(host).dataset["state"]).toBe("missing");
  expect(box(host).textContent).toContain("450 MB");
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["voice-libraries"]);
  expect(box(host).dataset["state"]).toBe("busy");
  lib.view.states["voice-libraries"] = { state: "installed", bytes: 450 * MB };
  await lib.tick();
  expect(box(host).dataset["state"]).toBe("ready");
});

test("while the voice libraries download the box names them, and a model behind them waits its turn", async () => {
  const host = makeHost();
  const lib = library({
    "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB },
    "kokoro-en": { state: "queued", bytes: 0 },
    "voice-libraries": { state: "downloading", bytes: 0 },
  });
  lib.view.helpers.push({ id: "voice-libraries", label: "Voice libraries", sizeMb: 450, license: "various" });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  expect(host.querySelector(".ob-vnow")?.textContent).toContain("voice libraries, 450 MB");
  expect(host.querySelector('.ob-vstate[data-model="kokoro-en"]')?.textContent).toBe("Waiting its turn");
  const bar = host.querySelector(".ob-vbar-still");
  await lib.tick();
  expect(host.querySelector(".ob-vbar-still")).toBe(bar);
  expect(host.querySelector(".ob-vextra")?.textContent).toBe("Also neededruns the voice · 484 MBInstalling…");
  lib.view.states["voice-libraries"] = { state: "installed", bytes: 450 * MB };
  lib.view.states["kokoro-en"] = { state: "downloading", bytes: 100 * MB };
  await lib.tick();
  expect(host.querySelector(".ob-vnow")).toBeNull();
  expect(host.querySelector(".ob-vextra .ob-vstate")?.textContent).toBe("✓ On this Mac");
  expect(box(host).dataset["state"]).toBe("busy");
});

test("a model that was swapped for another stops downloading; one that is here or was started elsewhere is left alone", async () => {
  const host = makeHost();
  const lib = library({ "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB }, "qwen3-tts-ru": { state: "downloading", bytes: 1 } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["kokoro-en"]);
  pickModel(host, "en", "qwen3-tts-ru");
  await settle();
  expect(lib.stopped).toEqual(["kokoro-en"]);
  pickModel(host, "stt", "parakeet-tdt-0.6b-v3");
  await settle();
  expect(lib.stopped).toEqual(["kokoro-en"]);
});

test("a model swapped while its request is on the way is stopped once the answer comes; one still waiting is never asked for", async () => {
  const host = makeHost();
  const lib = library();
  const held: (() => void)[] = [];
  const download = lib.api.download;
  lib.api.download = async (id) => {
    await new Promise<void>((done) => { held.push(done); });
    return download(id);
  };
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-dlall");
  await settle();
  pickModel(host, "stt", "parakeet-tdt-0.6b-v3");
  pickModel(host, "en", "qwen3-tts-ru");
  await settle();
  expect(lib.stopped).toEqual([]);
  held.shift()!();
  await settle();
  await settle();
  expect(lib.asked).toEqual(["whisper-large-v3-turbo"]);
  expect(lib.stopped).toEqual(["whisper-large-v3-turbo"]);
});

test("a stop that got no answer is tried again on the next look", async () => {
  const host = makeHost();
  const lib = library({ "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB } });
  const stop = lib.api.stop!;
  let down = true;
  let tries = 0;
  lib.api.stop = (id) => {
    tries += 1;
    return down ? Promise.resolve({ kind: "unreachable" }) : stop(id);
  };
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-dlall");
  await settle();
  pickModel(host, "en", "qwen3-tts-ru");
  await settle();
  expect([tries, lib.stopped]).toEqual([1, []]);
  down = false;
  await lib.tick();
  expect(lib.stopped).toEqual(["kokoro-en"]);
});

test("while Engine only looks whether the libraries are here, the row does not say they wait their turn", async () => {
  const host = makeHost();
  const lib = library({ "voice-libraries": { state: "queued", bytes: 0 } });
  lib.view.helpers.push({ id: "voice-libraries", label: "Voice libraries", sizeMb: 450, license: "various" });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  expect(host.querySelector(".ob-vextra .ob-vstate")?.textContent).toBe("");
});

test("removing a language stops its voice", async () => {
  const host = makeHost();
  const lib = library({ "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB }, "kokoro-en": { state: "installed", bytes: 345 * MB } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  const addUkrainian = (): void => {
    click(host, ".ob-add");
    click(host, '.ob-addlang[data-language="uk"]');
  };
  addUkrainian();
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["holos-uk"]);
  click(host, '.ob-tile[data-language="uk"] .ob-remove');
  await settle();
  expect(lib.stopped).toEqual(["holos-uk"]);
});

test("one voice for two languages keeps downloading when one of them is removed", async () => {
  const host = makeHost();
  const lib = library({ "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB } });
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  h.setSettings({ voice: { stt: "whisper-large-v3-turbo", voices: { en: "pokka", uk: "pokka" } } });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["pokka"]);
  click(host, '.ob-tile[data-language="uk"] .ob-remove');
  await settle();
  expect(lib.stopped).toEqual([]);
});

test("a failed download shows Retry; where the Engine cannot download, the button is off and says why", async () => {
  const host = makeHost();
  const lib = library({ "kokoro-en": { state: "failed", bytes: 0, detail: "network" } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  const retry = box(host).querySelector<HTMLButtonElement>(".ob-dlall")!;
  expect([retry.textContent, retry.title]).toEqual(["Retry", "network"]);
  expect(stateOf(host, "en").dataset["state"]).toBe("failed");
  expect(stateOf(host, "en").textContent).toBe("Retry");

  const other = makeHost();
  const off = library({}, false);
  renderOnboarding(other, { ...init, voiceModels: off.api }, { onDone: () => {} });
  toLanguages(other);
  await settle();
  const b = box(other).querySelector<HTMLButtonElement>(".ob-dlall")!;
  expect(b.disabled).toBe(true);
  expect(b.title).toContain("macOS");
  expect(stateOf(other, "en").textContent).toBe("Not on this Mac");
});

test("an Engine that is not up yet is asked again; leaving the step or closing onboarding stops the polling", async () => {
  const host = makeHost();
  const lib = library();
  lib.setAnswer(() => ({ kind: "unreachable" }));
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  expect(stateOf(host, "en").textContent).toBe("Waiting for Engine…");
  expect(lib.timers.length).toBe(1);
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  expect(box(host).querySelector(".ob-dlall")).not.toBeNull();

  click(host, ".ob-dlall");
  await settle();
  expect(lib.timers.length).toBe(1);
  click(host, ".ob-back");
  expect(lib.timers.length).toBe(0);
  const before = lib.loads();
  click(host, ".ob-next");
  await settle();
  expect(lib.loads()).toBe(before + 1);
  expect(lib.timers.length).toBe(1);
  h.destroy();
  expect(lib.timers.length).toBe(0);
});

test("rows show the models the Engine uses now; only a model picked here is handed over", async () => {
  const host = makeHost();
  const lib = library();
  const early: VoiceChoice[] = [];
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {}, onVoice: (v) => early.push(v) });
  toLanguages(host);
  await settle();
  h.setSettings({ voice: { stt: "whisper-large-v3-turbo", voices: { uk: "zonos3-mini", en: "macos-say", ru: "qwen3-tts-ru" } } });
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe("whisper-large-v3-turbo");
  expect(host.querySelector('.ob-vrow[data-row="en"] .ob-vmodel')!.getAttribute("data-model")).toBe("macos-say");
  click(host, ".ob-next");
  expect(early).toEqual([{ languages: ["en"], voices: {} }]);

  click(host, ".ob-back");
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  expect(host.querySelector('.ob-vrow[data-row="uk"] .ob-vmodel')!.getAttribute("data-model")).toBe("zonos3-mini");
  pickModel(host, "uk", "holos-uk");
  expect(h.result().voice).toEqual({ languages: ["en", "uk"], voices: { uk: "holos-uk" } });
});

test("a model that is downloading stays the row's model when the rows change; a refused download says why at once", async () => {
  const host = makeHost();
  const lib = library();
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-dlall");
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ru"]');
  click(host, '.ob-tile[data-language="en"] .ob-remove');
  expect(rows(host)).toEqual(["stt", "ru"]);
  expect(h.result().voice?.stt).toBe("whisper-large-v3-turbo");

  const note = (): HTMLElement => host.querySelector<HTMLElement>('.ob-problem[role="status"]')!;
  expect(note().hidden).toBe(true);
  lib.setAnswer(() => ({ kind: "refused", detail: "Not enough disk space." }));
  click(host, ".ob-dlall");
  await settle();
  expect([note().hidden, note().textContent]).toEqual([false, "Not enough disk space."]);
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  expect(note().hidden).toBe(true);
});

test("adding a language keeps the default listening model, recommended and first in the menu; the one tuned for it is only offered there", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  expect(host.querySelector(".ob-nudge")).toBeNull();
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe(RECOMMENDED_STT);
  expect(h.result().voice?.stt).toBeUndefined();
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  const items = [...host.querySelectorAll<HTMLElement>('.ob-menu[data-pick="stt"] .ob-menuitem[data-model]')].map((i) => i.dataset["model"]);
  expect(items).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3-uk", "parakeet-tdt-0.6b-v3"]);
});

test("Add language is searchable by the English name and the language's own; Polish gets the Mac's voice, German a downloaded one", async () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  const search = host.querySelector<HTMLInputElement>(".ob-langsearch")!;
  expect(document.activeElement).toBe(search);
  const shown = (q: string): (string | undefined)[] => {
    search.value = q;
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    return [...host.querySelectorAll<HTMLElement>(".ob-addlang")].filter((b) => !b.hidden).map((b) => b.dataset["language"]);
  };
  const none = host.querySelector<HTMLElement>(".ob-langpick .ob-hint")!;
  expect(shown("deut")).toEqual(["de"]);
  expect(shown(" POLISH ")).toEqual(["pl"]);
  expect(none.hidden).toBe(true);
  expect(shown("klingon")).toEqual([]);
  expect(none.hidden).toBe(false);
  shown("");
  const model = (l: string): string | null => host.querySelector(`.ob-vrow[data-row="${l}"] .ob-vmodel`)!.getAttribute("data-model");
  click(host, '.ob-addlang[data-language="pl"]');
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="de"]');
  expect([model("pl"), model("de")]).toEqual(["macos-say", "qwen3-tts-ru"]);
  expect(host.querySelector(".ob-nudge")).toBeNull();
});

test("a language the listening model does not hear: the row says so and one that hears it is offered", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  pickModel(host, "stt", "parakeet-tdt-0.6b-v3");
  const kind = (): string => host.querySelector('.ob-vrow[data-row="stt"] .ob-vkind')!.textContent ?? "";
  expect(kind()).toContain("all languages");
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ja"]');
  expect(kind()).toContain("not 日本語");
  expect(host.querySelector(".ob-nudge-text")!.textContent).toContain("does not hear 日本語");
  expect(h.result().voice?.stt).toBe("parakeet-tdt-0.6b-v3");
  click(host, ".ob-nudge-use");
  expect(h.result().voice?.stt).toBe("whisper-large-v3-turbo");
  expect(kind()).toContain("all languages");
  expect(host.querySelector(".ob-nudge")).toBeNull();
});

test("Keep turns the offer of another listening model away for good, and the model stays", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  pickModel(host, "stt", "parakeet-tdt-0.6b-v3");
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ja"]');
  click(host, ".ob-nudge-keep");
  expect(host.querySelector(".ob-nudge")).toBeNull();
  click(host, ".ob-back");
  click(host, ".ob-next");
  expect(rows(host)).toEqual(["stt", "en", "ja"]);
  expect(host.querySelector(".ob-nudge")).toBeNull();
  expect(h.result().voice?.stt).toBe("parakeet-tdt-0.6b-v3");
});

const recommended = (host: HTMLElement, sel: string): string[] =>
  [...host.querySelectorAll<HTMLElement>(sel)].filter((x) => x.querySelector(".em-badge")?.textContent === "Recommended").map((x) => x.dataset["model"] ?? "");

test("a model tuned for one language is offered only once that language is added; the default stays the recommended one", async () => {
  const host = makeHost();
  const lib = library();
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  const item = '.ob-menu[data-pick="stt"] .ob-menuitem[data-model]';
  const badge = (row: string): string | null | undefined => host.querySelector(`.ob-vrow[data-row="${row}"] .ob-vhead .em-badge`)?.textContent;
  expect([badge("stt"), badge("en")]).toEqual(["Recommended", "Recommended"]);
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  expect(host.querySelector(`${item}[data-model="parakeet-tdt-0.6b-v3-uk"]`)).toBeNull();
  expect(recommended(host, item)).toEqual(["whisper-large-v3-turbo"]);
  click(host, ".ob-browse");
  expect(host.querySelector(".ob-cathead")!.textContent).toBe("Best for English");
  expect([...host.querySelectorAll<HTMLElement>(".ob-catrow")].at(-1)!.dataset["model"]).toBe("parakeet-tdt-0.6b-v3-uk");
  expect(recommended(host, ".ob-catrow")).toEqual(["whisper-large-v3-turbo"]);
  click(host, ".ob-catback");

  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  expect(badge("stt")).toBe("Recommended");
  expect(badge("uk")).toBe("Recommended");
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  expect(host.querySelector(`${item}[data-model="parakeet-tdt-0.6b-v3-uk"]`)).not.toBeNull();
  expect(recommended(host, item)).toEqual(["whisper-large-v3-turbo"]);
});

test("Browse all models opens the row's whole catalogue: best fits for the user's languages first, searchable; a pick returns to the step", async () => {
  const host = makeHost();
  const lib = library({ "whisper-large-v3-turbo": { state: "installed", bytes: 1615 * MB } });
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  click(host, ".ob-browse");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Listening model");
  expect(host.querySelector(".ob-cathead")!.textContent).toBe("Best for English + Українська");
  const shown = (): string[] => [...host.querySelectorAll<HTMLElement>(".ob-catrow")].map((r) => r.dataset["model"] ?? "");
  expect(shown()).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3-uk", "parakeet-tdt-0.6b-v3"]);
  expect(host.querySelector('.ob-catrow[data-model="parakeet-tdt-0.6b-v3-uk"]')!.textContent).toContain("Tuned for Українська");
  const used = host.querySelector<HTMLElement>('.ob-catrow[aria-checked="true"]')!;
  expect(used.dataset["model"]).toBe("whisper-large-v3-turbo");
  expect(used.textContent).toContain("on this Mac · in use now");
  const search = host.querySelector<HTMLInputElement>(".ob-search")!;
  search.value = "whisper";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  expect(shown()).toEqual(["whisper-large-v3-turbo"]);
  expect(host.querySelector(".ob-search")).toBe(search);
  search.value = "no such model";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  expect(shown()).toEqual([]);
  search.value = "";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  click(host, '.ob-catrow[data-model="parakeet-tdt-0.6b-v3-uk"]');
  expect(host.querySelector(".ob-title")!.textContent).toBe("Which languages do we speak?");
  expect(h.result().voice?.stt).toBe("parakeet-tdt-0.6b-v3-uk");

  click(host, '.ob-vrow[data-row="uk"] .ob-change');
  click(host, ".ob-browse");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Voice for Українська");
  expect([...host.querySelectorAll(".ob-cathead")].map((x) => x.textContent)).toEqual(["Made for Українська", "Speak any language"]);
  expect(shown()[0]).toBe("holos-uk");
  click(host, ".ob-catback");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Which languages do we speak?");
  expect(h.result().voice?.voices).toEqual({ uk: "holos-uk" });
});

test("the language search keeps the focus when the Engine's first answer arrives", async () => {
  const host = makeHost();
  const lib = library();
  lib.setAnswer(() => ({ kind: "refused", detail: "not up yet" }));
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  const typed = host.querySelector<HTMLInputElement>(".ob-langsearch")!;
  typed.value = "ger";
  typed.dispatchEvent(new window.Event("input", { bubbles: true }));
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  const now = host.querySelector<HTMLInputElement>(".ob-langsearch")!;
  expect(now.value).toBe("ger");
  expect(document.activeElement).toBe(now);
});

const toLanguagesWith = (host: HTMLElement, way: "voice" | "keyboard"): void => {
  click(host, ".ob-next");
  click(host, `.ob-mode[data-usage="${way}"]`);
  click(host, ".ob-next");
};
const next = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".ob-next")!;
const dl = (host: HTMLElement, row: string): HTMLButtonElement | null => stateOf(host, row).querySelector<HTMLButtonElement>(".ob-dl");
const EN_STT = "whisper-large-v3-turbo";
const HAVE: ModelState = { state: "installed", bytes: 1 };
const ALL = { [EN_STT]: HAVE, "kokoro-en": HAVE };

test("Talk: Continue waits until every needed model is here; a row's Download asks for that model and the helpers only", async () => {
  const host = makeHost();
  const lib = library({ "smart-turn-v3": { state: "missing", bytes: 0 } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  expect(next(host).disabled).toBe(true);
  await settle();
  expect(next(host).disabled).toBe(true);
  expect(next(host).title).not.toBe("");
  expect(host.querySelector<HTMLElement>(".ob-vrows")!.hidden).toBe(false);
  expect(box(host).textContent).toContain("Continue waits");
  click(host, ".ob-next");
  expect(rows(host)).toEqual(["stt", "en"]);

  const en = dl(host, "en")!;
  expect(en.getAttribute("aria-label")).toBe(`Download ${lib.view.models.find((m) => m.id === "kokoro-en")!.label}`);
  en.click();
  await settle();
  expect(lib.asked).toEqual(["kokoro-en", "smart-turn-v3"]);
  expect(dl(host, "en")).toBeNull();
  expect(dl(host, "stt")).not.toBeNull();
  Object.assign(lib.view.states, { "kokoro-en": HAVE, "smart-turn-v3": HAVE });
  await lib.tick();
  expect(next(host).disabled).toBe(true);
  dl(host, "stt")!.click();
  await settle();
  expect(box(host).textContent).toContain("Continue opens when");
  lib.view.states[EN_STT] = HAVE;
  await lib.tick();
  expect(next(host).disabled).toBe(false);
  expect(next(host).title).toBe("");
  click(host, ".ob-next");
  expect(host.querySelector(".ob-vrows")).toBeNull();
});

test("Talk: a row keeps its Download button, and the focus on it, while another model downloads", async () => {
  const host = makeHost();
  const lib = library();
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  dl(host, "en")!.focus();
  dl(host, "en")!.click();
  await settle();
  expect(document.activeElement).not.toBe(document.body);
  const stt = dl(host, "stt")!;
  stt.focus();
  await lib.tick();
  expect(dl(host, "stt")).toBe(stt);
  expect(document.activeElement).toBe(stt);
});

test("Talk is no trap: a failure can be retried, another model picked, or Type chosen", async () => {
  const failed: ModelState = { state: "failed", bytes: 0, detail: "no space" };
  const host = makeHost();
  const lib = library({ ...ALL, [EN_STT]: failed });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  expect(next(host).disabled).toBe(true);
  expect(box(host).textContent).toContain("Reason: no space.");
  expect(stateOf(host, "stt").title).toBe("no space");
  dl(host, "stt")!.click();
  await settle();
  expect(lib.asked).toEqual([EN_STT]);
  lib.view.states[EN_STT] = failed;
  await lib.tick();
  expect(dl(host, "stt")!.textContent).toBe("Retry");

  lib.view.states["parakeet-tdt-0.6b-v3"] = HAVE;
  pickModel(host, "stt", "parakeet-tdt-0.6b-v3");
  expect(next(host).disabled).toBe(false);
  pickModel(host, "stt", EN_STT);
  expect(next(host).disabled).toBe(true);

  click(host, ".ob-back");
  click(host, '.ob-mode[data-usage="keyboard"]');
  click(host, ".ob-next");
  await settle();
  expect(next(host).disabled).toBe(false);
});

test("Talk: an Engine that stays silent is asked for as long as the step waits for it, and an unanswered Download says so", async () => {
  const host = makeHost();
  const lib = library();
  lib.setAnswer(() => ({ kind: "unreachable" }));
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  for (let i = 0; i < 40; i++) await lib.tick();
  expect(lib.timers.length).toBe(1);
  expect(next(host).disabled).toBe(true);
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  lib.setAnswer(() => ({ kind: "unreachable" }));
  dl(host, "en")!.click();
  await settle();
  expect(host.textContent).toContain("Engine did not answer");
});

test("where the Engine cannot download, or has no model list, Talk does not wait", async () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, voiceModels: library({}, false).api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  expect(next(host).disabled).toBe(false);
  const bare = makeHost();
  renderOnboarding(bare, init, { onDone: () => {} });
  toLanguagesWith(bare, "voice");
  expect(next(bare).disabled).toBe(false);
});

test("Continue with Talk already turns voice on, so it loads before Start; going back to Type takes that away only if voice was off", async () => {
  for (const wasOn of [false, true]) {
    const host = makeHost();
    const sent: unknown[] = [];
    const h = renderOnboarding(host, { ...init, voiceModels: library(ALL).api }, { onDone: () => {}, onVoice: (_, way) => sent.push(way) });
    h.setSettings({ voiceOn: wasOn });
    toLanguagesWith(host, "voice");
    await settle();
    click(host, ".ob-next");
    expect(sent).toEqual([{ usage: "voice" }]);
    expect(h.opens()).toBe("voice");
    click(host, ".ob-back");
    click(host, ".ob-back");
    click(host, '.ob-mode[data-usage="keyboard"]');
    click(host, ".ob-next");
    click(host, ".ob-next");
    expect(sent[1]).toEqual(wasOn ? { usage: "keyboard" } : { usage: "keyboard", voiceOff: true });
    expect(h.result().voiceOff).toBe(wasOn ? undefined : true);
    expect(h.opens()).toBe("keyboard");
  }
});

test("Skip while Talk still waits for its models opens the window, not a voice that cannot answer", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  click(host, ".ob-skip");
  expect(h.result().usage).toBe("voice");
  expect(h.opens()).toBe("keyboard");
});

test("settings that arrive only after Talk was handed over are not mistaken for voice having been on", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library(ALL).api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  click(host, ".ob-next");
  h.setSettings({ voiceOn: true });
  click(host, ".ob-back");
  click(host, ".ob-back");
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(h.result().voiceOff).toBe(true);
});

test("a stored Talk that arrives while the language step is open closes Continue", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library().api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  expect(next(host).disabled).toBe(false);
  h.setSettings({ usage: "voice" });
  expect(next(host).disabled).toBe(true);
  expect(box(host).textContent).toContain("Continue waits");
  expect(host.querySelector<HTMLElement>(".ob-vrows")!.hidden).toBe(false);
});

test("a stored Talk that arrives after the polling gave up starts it again", async () => {
  const host = makeHost();
  const lib = library(ALL);
  lib.setAnswer(() => ({ kind: "unreachable" }));
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  for (let i = 0; i < 40; i++) await lib.tick();
  expect(lib.timers.length).toBe(0);
  h.setSettings({ usage: "voice" });
  expect(next(host).disabled).toBe(true);
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  expect(next(host).disabled).toBe(false);
});

test("Talk also waits for the default voice after its language is removed, because the Engine still loads it", async () => {
  const host = makeHost();
  const lib = library({ [EN_STT]: HAVE, "holos-uk": HAVE });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  click(host, '.ob-tile[data-language="en"] .ob-remove');
  expect(rows(host)).toEqual(["stt", "uk"]);
  expect(next(host).disabled).toBe(true);
  click(host, ".ob-dlall");
  await settle();
  expect(lib.asked).toEqual(["kokoro-en"]);
});

test("a stored default voice that arrives late is checked too, though its language was removed", async () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, voiceModels: library({ ...ALL, "holos-uk": HAVE }).api }, { onDone: () => {} });
  toLanguagesWith(host, "voice");
  await settle();
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  click(host, '.ob-tile[data-language="en"] .ob-remove');
  expect(next(host).disabled).toBe(false);
  h.setSettings({ voice: { stt: EN_STT, voices: { en: "qwen3-tts-ru" } } });
  expect(next(host).disabled).toBe(true);
  h.setSettings({ voice: { stt: EN_STT, voices: { en: "kokoro-en" } } });
  expect(next(host).disabled).toBe(false);
});
