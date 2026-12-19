/** Onboarding's languages step: DOM tests (happy-dom) against a scripted model library; timers injected. */
import { expect, test } from "bun:test";
import { renderOnboarding, type OnboardingResult } from "./onboarding.js";
import type { VoiceChoice } from "./language.js";
import type { VoiceModelsApi } from "./language-step.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import type { VoiceModelsResult } from "../settings/api.js";
import type { ModelState, VoiceModelsView } from "../settings/types.js";
// The daemon's real catalogue: the step's recommended ids must exist in it.
import { VOICE_MODELS } from "../../../daemon/domains/settings/catalog.js";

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
/** Let the step's awaited library calls settle. */
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

/** The library as the daemon would answer, with every downloadable model missing unless said otherwise. */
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
    setTimer: (fn) => { timers.push(fn); return fn; },
    clearTimer: (id) => { const i = timers.indexOf(id as () => void); if (i >= 0) timers.splice(i, 1); },
  };
  return {
    api, view, asked, timers,
    loads: () => loads,
    setAnswer: (a: () => VoiceModelsResult) => { answer = a; },
    /** Run the one pending poll. */
    tick: async (): Promise<void> => { timers.shift()?.(); await settle(); },
  };
}

test("English is the only language at first, under the listening row; each row names its model and size from the Engine", async () => {
  const host = makeHost();
  const lib = library();
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  expect(rows(host)).toEqual(["stt", "en"]);
  // Before the Engine answers: the recommended ids, nothing to change or download yet.
  expect(modelText(host, "en")).toBe("kokoro-en");
  expect(host.querySelector<HTMLButtonElement>('.ob-vrow[data-row="en"] .ob-change')!.disabled).toBe(true);
  expect(host.querySelector(".ob-dl")).toBeNull();
  await settle();
  const en = lib.view.models.find((m) => m.id === "kokoro-en")!;
  const stt = lib.view.models.find((m) => m.id === "parakeet-tdt-0.6b-v3")!;
  expect(modelText(host, "en")).toBe(`${en.label} · ${en.sizeMb} MB`);
  expect(modelText(host, "stt")).toBe(`${stt.label} · 2.5 GB`);
  expect(stateOf(host, "en").querySelector(".ob-dl")!.textContent).toBe("Download");
  // One language, one voice model for it in this catalogue besides the system voice: Change is offered.
  expect(host.querySelector<HTMLButtonElement>('.ob-vrow[data-row="stt"] .ob-change')!.disabled).toBe(false);
  // The only language cannot be removed.
  expect(host.querySelector(".ob-remove")).toBeNull();
  expect(host.querySelector(".ob-vhint")!.textContent).toContain("still to download");
  // Nothing is downloading: no poll is waiting.
  expect(lib.timers.length).toBe(0);
});

test("Add language adds a row with that language's own voice; Remove takes it away again", async () => {
  const host = makeHost();
  const lib = library();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; } });
  toLanguages(host);
  await settle();
  click(host, ".ob-add");
  expect([...host.querySelectorAll<HTMLElement>(".ob-addlang")].map((b) => b.textContent)).toEqual(["Українська", "Русский"]);
  click(host, '.ob-addlang[data-language="uk"]');
  expect(rows(host)).toEqual(["stt", "en", "uk"]);
  expect(host.querySelector('.ob-vrow[data-row="uk"] .ob-vmodel')!.getAttribute("data-model")).toBe("holos-uk");
  // English came first, so it still decides the recommended listening model.
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe("parakeet-tdt-0.6b-v3");
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ru"]');
  // Every language is listed: nothing left to add.
  expect(host.querySelector(".ob-add")).toBeNull();
  click(host, '.ob-vrow[data-row="ru"] .ob-remove');
  expect(rows(host)).toEqual(["stt", "en", "uk"]);
  click(host, ".ob-skip");
  // The step was changed, so even Skip hands the choice over.
  // English was left alone, so the Engine keeps its voice. Ukrainian was added by hand: its
  // voice is named, or it would speak with the stand-in. The removed language names nothing.
  expect(done?.voice).toEqual({ languages: ["en", "uk"], voices: { uk: "holos-uk" } });
});

test("Change opens a picker of the Engine's models for that row; the pick is what Continue hands over", async () => {
  const host = makeHost();
  const lib = library();
  const early: VoiceChoice[] = [];
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; }, onVoice: (v) => early.push(v) });
  toLanguages(host);
  await settle();
  click(host, '.ob-vrow[data-row="stt"] .ob-change');
  const stt = host.querySelector<HTMLSelectElement>('.ob-vselect[data-pick="stt"]')!;
  expect(document.activeElement).toBe(stt);
  expect([...stt.options].map((o) => o.value)).toEqual(lib.view.models.filter((m) => m.stage === "stt").map((m) => m.id));
  expect(stt.value).toBe("parakeet-tdt-0.6b-v3");
  stt.value = "whisper-large-v3-turbo";
  stt.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(host.querySelector(".ob-vselect")).toBeNull();
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe("whisper-large-v3-turbo");

  // A language's picker lists only voices that speak it.
  click(host, '.ob-vrow[data-row="en"] .ob-change');
  const en = host.querySelector<HTMLSelectElement>('.ob-vselect[data-pick="en"]')!;
  expect([...en.options].map((o) => o.value)).toEqual(lib.view.models.filter((m) => m.stage === "tts" && m.languages.includes("en")).map((m) => m.id));
  en.value = "macos-say";
  en.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(stateOf(host, "en").textContent).toBe("Built in");

  click(host, ".ob-next");
  const voice = { languages: ["en"], stt: "whisper-large-v3-turbo", voices: { en: "macos-say" } };
  expect(early).toEqual([voice]);
  for (let i = 0; i < 2; i++) click(host, ".ob-next");
  expect(done?.voice).toEqual(voice);
});

test("Continue confirms the languages even untouched, naming no model; Skip on an untouched step hands nothing over", async () => {
  const host = makeHost();
  const early: VoiceChoice[] = [];
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onVoice: (v) => early.push(v) });
  toLanguages(host);
  click(host, ".ob-next");
  // The Engine never answered here: its models are unknown, so none is named (none can be overwritten).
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

test("Download asks the Engine for that model, then shows progress with sizes until it is on this Mac", async () => {
  const host = makeHost();
  const lib = library();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: (r) => { done = r; } });
  toLanguages(host);
  await settle();
  const cell = (): HTMLElement => stateOf(host, "stt");
  cell().querySelector<HTMLElement>(".ob-dl")!.click();
  // At once, before the Engine answers: no second click possible.
  expect(cell().querySelector(".ob-dl")).toBeNull();
  expect(cell().textContent).toBe("Starting…");
  await settle();
  expect(lib.asked).toEqual(["parakeet-tdt-0.6b-v3"]);
  expect(cell().dataset["state"]).toBe("downloading");
  // A poll is waiting while it downloads; each one repaints the cell in place.
  expect(lib.timers.length).toBe(1);
  const rowBefore = host.querySelector('.ob-vrow[data-row="stt"]');
  lib.view.states["parakeet-tdt-0.6b-v3"] = { state: "downloading", bytes: 1040 * MB };
  await lib.tick();
  const bar = cell().querySelector<HTMLProgressElement>("progress")!;
  expect([bar.value, bar.max]).toEqual([1040 * MB, 2510 * MB]);
  expect(cell().textContent).toBe("1.0 GB of 2.5 GB");
  expect(host.querySelector('.ob-vrow[data-row="stt"]')).toBe(rowBefore);
  lib.view.states["parakeet-tdt-0.6b-v3"] = { state: "installed", bytes: 2510 * MB };
  await lib.tick();
  expect(cell().textContent).toBe("✓ On this Mac");
  // Done: the polling stops.
  expect(lib.timers.length).toBe(0);
  click(host, ".ob-skip");
  // A download here is a choice of that model.
  expect(done?.voice?.stt).toBe("parakeet-tdt-0.6b-v3");
});

test("the first download also fetches the helpers every conversation needs, when they are missing", async () => {
  const host = makeHost();
  const lib = library({ "silero-vad": { state: "missing", bytes: 0 }, "smart-turn-v3": { state: "missing", bytes: 0 } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  stateOf(host, "en").querySelector<HTMLElement>(".ob-dl")!.click();
  await settle();
  expect(lib.asked).toEqual(["kokoro-en", "silero-vad", "smart-turn-v3"]);
});

test("a failed download shows Retry; where the Engine cannot download, the button is off and says why", async () => {
  const host = makeHost();
  const lib = library({ "kokoro-en": { state: "failed", bytes: 0, detail: "network" } });
  renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  const retry = stateOf(host, "en").querySelector<HTMLButtonElement>(".ob-dl")!;
  expect([retry.textContent, retry.title]).toEqual(["Retry", "network"]);

  const other = makeHost();
  const off = library({}, false);
  renderOnboarding(other, { ...init, voiceModels: off.api }, { onDone: () => {} });
  toLanguages(other);
  await settle();
  const b = stateOf(other, "en").querySelector<HTMLButtonElement>(".ob-dl")!;
  expect(b.disabled).toBe(true);
  expect(b.title).toContain("macOS");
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
  expect(stateOf(host, "en").querySelector(".ob-dl")).not.toBeNull();

  // A download is running: a poll is waiting. Back to the previous step: it is cancelled.
  stateOf(host, "en").querySelector<HTMLElement>(".ob-dl")!.click();
  await settle();
  expect(lib.timers.length).toBe(1);
  click(host, ".ob-back");
  expect(lib.timers.length).toBe(0);
  // Coming back asks at once and follows the download again.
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
  // An install that already chose its models (onboarding shown again).
  h.setSettings({ voice: { stt: "whisper-large-v3-turbo", voices: { uk: "zonos3-mini", en: "macos-say", ru: "qwen3-tts-ru" } } });
  expect(host.querySelector('.ob-vrow[data-row="stt"] .ob-vmodel')!.getAttribute("data-model")).toBe("whisper-large-v3-turbo");
  expect(host.querySelector('.ob-vrow[data-row="en"] .ob-vmodel')!.getAttribute("data-model")).toBe("macos-say");
  click(host, ".ob-next");
  expect(early).toEqual([{ languages: ["en"], voices: {} }]);

  click(host, ".ob-back");
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="uk"]');
  expect(host.querySelector('.ob-vrow[data-row="uk"] .ob-vmodel')!.getAttribute("data-model")).toBe("zonos3-mini");
  click(host, '.ob-vrow[data-row="uk"] .ob-change');
  const uk = host.querySelector<HTMLSelectElement>('.ob-vselect[data-pick="uk"]')!;
  uk.value = "holos-uk";
  uk.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(h.result().voice).toEqual({ languages: ["en", "uk"], voices: { uk: "holos-uk" } });
});

test("a model that is downloading stays the row's model when the rows change; a refused download says why at once", async () => {
  const host = makeHost();
  const lib = library();
  const h = renderOnboarding(host, { ...init, voiceModels: lib.api }, { onDone: () => {} });
  toLanguages(host);
  await settle();
  stateOf(host, "stt").querySelector<HTMLElement>(".ob-dl")!.click();
  await settle();
  // Russian first would recommend Whisper: the listening model being downloaded is kept.
  click(host, ".ob-add");
  click(host, '.ob-addlang[data-language="ru"]');
  click(host, '.ob-vrow[data-row="en"] .ob-remove');
  expect(rows(host)).toEqual(["stt", "ru"]);
  expect(h.result().voice?.stt).toBe("parakeet-tdt-0.6b-v3");

  const note = (): HTMLElement => host.querySelector<HTMLElement>('.ob-problem[role="status"]')!;
  expect(note().hidden).toBe(true);
  lib.setAnswer(() => ({ kind: "refused", detail: "Not enough disk space." }));
  stateOf(host, "ru").querySelector<HTMLElement>(".ob-dl")!.click();
  await settle();
  expect([note().hidden, note().textContent]).toEqual([false, "Not enough disk space."]);
  // The next good answer clears it.
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  expect(note().hidden).toBe(true);
});
