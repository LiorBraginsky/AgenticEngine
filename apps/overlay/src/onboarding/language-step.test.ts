import { expect, test } from "bun:test";
import { DEFAULT_STT, recommendedVoice, VOICE_LIBRARIES, type VoiceChoices } from "@agentic/contracts";
import { renderOnboarding, type OnboardingHandle, type OnboardingResult } from "./onboarding.js";
import type { VoiceChoice } from "./voice-choice.js";
import type { VoiceModelsApi } from "./voice-load.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import type { VoiceModelsResult } from "../settings/api.js";
import type { ModelState, VoiceModelsView } from "../settings/types.js";
import { VOICE_LANGUAGES, VOICE_MODELS } from "../../../daemon/domains/settings/catalog.js";

const MB = 1_000_000;
const HAVE: ModelState = { state: "installed", bytes: 1 };
const EN = recommendedVoice("en");
const UK = recommendedVoice("uk");
const ALL = { [DEFAULT_STT]: HAVE, [EN]: HAVE };
const LAST = 6;

const click = (host: HTMLElement, sel: string): void => host.querySelector<HTMLElement>(sel)!.click();
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const shown = (host: HTMLElement): string[] => [...host.querySelectorAll<HTMLElement>(".ob-row[data-language]")].map((r) => r.dataset["language"] ?? "");
const note = (host: HTMLElement): string => host.querySelector(".ob-note")?.textContent ?? "";
const start = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".ob-next")!;
const typeFirst = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".ob-type")!;
const title = (host: HTMLElement): string => host.querySelector(".ob-title")?.textContent ?? "";
const part = (host: HTMLElement, key: string): HTMLElement => host.querySelector<HTMLElement>(`.ob-row[data-part="${key}"]`)!;
const addLanguage = (host: HTMLElement, l: string): void => { click(host, ".ob-add"); click(host, `.ob-addlang[data-language="${l}"]`); };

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
    tick: async (): Promise<void> => { timers.shift()?.(); await settle(); },
  };
}

interface Opened {
  host: HTMLElement;
  h: OnboardingHandle;
  sent: { voice: VoiceChoice; way: unknown }[];
  done: OnboardingResult[];
}

function open(api: VoiceModelsApi | undefined, way?: "voice" | "keyboard"): Opened {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const sent: Opened["sent"] = [];
  const done: OnboardingResult[] = [];
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE, ...(api !== undefined ? { voiceModels: api } : {}) }, {
    onDone: (r) => done.push(r),
    onVoice: (voice, picked) => sent.push({ voice, way: picked }),
  });
  click(host, ".ob-next");
  if (way !== undefined) click(host, `.ob-mode[data-usage="${way}"]`);
  click(host, ".ob-next");
  return { host, h, sent, done };
}

const toLast = (host: HTMLElement): void => { while (host.querySelector(".onboarding-card")!.getAttribute("data-step") !== String(LAST)) click(host, ".ob-next"); };

test("the step shows languages and one line about the download: no model is named, and nothing is asked for", async () => {
  const lib = library();
  const { host, h } = open(lib.api, "voice");
  expect(note(host)).toBe("I set up the voice myself: free, stays on this Mac. It downloads while you go on.");
  await settle();
  expect(shown(host)).toEqual(["en"]);
  expect(host.querySelector(".ob-remove")).toBeNull();
  expect(note(host)).toBe("I set up the voice myself: 2.1 GB, free, stays on this Mac. It downloads while you go on.");
  for (const m of VOICE_MODELS) expect(host.textContent).not.toContain(m.label);
  expect(lib.asked).toEqual([]);
  h.destroy();
});

test("a language is added from a searchable list in alphabetical order and removed again; one voice speaks both, so the size stays", async () => {
  const lib = library();
  const { host, h, sent } = open(lib.api);
  await settle();
  click(host, ".ob-add");
  expect(document.activeElement).toBe(host.querySelector(".ob-langsearch"));
  document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
  expect(host.querySelector(".ob-langsearch")).not.toBeNull();
  const names = [...host.querySelectorAll(".ob-addlang .ob-row-name")].map((n) => n.textContent ?? "");
  expect(names).toHaveLength(VOICE_LANGUAGES.length - 1);
  expect(names).toEqual([...names].sort());
  const field = host.querySelector<HTMLInputElement>(".ob-langsearch")!;
  const find = (q: string): (string | undefined)[] => {
    field.value = q;
    field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    return [...host.querySelectorAll<HTMLElement>(".ob-addlang")].filter((b) => !b.hidden).map((b) => b.dataset["language"]);
  };
  expect(find("polski")).toEqual(["pl"]);
  expect(find("klingon")).toEqual([]);
  expect(host.querySelector<HTMLElement>(".ob-find .ob-hint")!.hidden).toBe(false);
  expect(find("ukr")).toEqual(["uk"]);
  field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
  expect(shown(host)).toEqual(["en", "uk"]);
  expect(note(host)).toContain("2.1 GB");
  const orb = host.querySelector(".ob-band canvas, .ob-band .presence");
  expect(orb).not.toBeNull();
  addLanguage(host, "de");
  expect(host.querySelector(".ob-band canvas, .ob-band .presence")).toBe(orb);
  expect(shown(host)).toEqual(["en", "de", "uk"]);
  click(host, '.ob-row[data-language="de"] .ob-remove');
  expect(shown(host)).toEqual(["en", "uk"]);
  click(host, ".ob-next");
  expect(sent.at(-1)?.voice).toEqual({ add: ["uk"], remove: ["de"] });
  expect(lib.asked).toEqual([]);
  h.destroy();
});

test("the languages the Engine already has are shown, one of them can go, and a voice that is here needs no download", async () => {
  const stored: VoiceChoices = { stt: DEFAULT_STT, tts: { default: EN, languages: { en: EN, uk: UK } } };
  const { host, h } = open(library({ ...ALL, [UK]: HAVE }).api);
  await settle();
  h.setSettings({ voice: stored });
  expect(shown(host)).toEqual(["en", "uk"]);
  expect(note(host)).toBe("My voice for these languages is already on this Mac.");
  click(host, '.ob-row[data-language="uk"] .ob-remove');
  expect(shown(host)).toEqual(["en"]);
  expect(h.result().voice).toEqual({ add: [], remove: ["uk"] });
  expect(stored.tts.languages.uk).toBe(UK);
  h.destroy();
});

test("Continue is open with nothing downloaded, for Talk too, and hands the languages over; Skip on an untouched step hands nothing", async () => {
  for (const way of ["voice", "keyboard"] as const) {
    const { host, h, sent } = open(library().api, way);
    await settle();
    expect(start(host).disabled).toBe(false);
    click(host, ".ob-next");
    expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("3");
    expect(sent).toEqual([{ voice: { add: [], remove: [] }, way: way === "voice" ? { usage: "voice" } : {} }]);
    h.destroy();
  }
  const { host, h, done } = open(library().api);
  click(host, ".ob-skip");
  expect(done[0]?.voice).toBeUndefined();
  h.destroy();
});

test("the last step holds Start until every part is here, shows each part, and opens by itself", async () => {
  const lib = library();
  const { host, h } = open(lib.api, "voice");
  await settle();
  toLast(host);
  expect(title(host)).toBe("My voice is not here yet");
  lib.view.states[DEFAULT_STT] = { state: "downloading", bytes: 800 * MB };
  lib.view.states[EN] = { state: "queued", bytes: 0 };
  await lib.tick();
  expect(title(host)).toBe("Almost ready to talk");
  expect([start(host).disabled, typeFirst(host).hidden]).toEqual([true, false]);
  expect(part(host, "hear").textContent).toContain("0.8 of 1.6 GB");
  expect(part(host, "speak").textContent).toContain("Waiting its turn");
  expect(part(host, "tools").textContent).toContain("On this Mac");
  lib.view.states[DEFAULT_STT] = HAVE;
  lib.view.states[EN] = HAVE;
  typeFirst(host).focus();
  h.setSettings({ usage: "both" });
  expect(document.activeElement).toBe(typeFirst(host));
  await lib.tick();
  expect(document.activeElement).toBe(start(host));
  expect(host.querySelector(".ob-said")!.textContent).toContain("Press ⌘⌃O and speak");
  expect(title(host)).toBe("Press ⌘⌃O and speak");
  expect([start(host).disabled, typeFirst(host).hidden]).toEqual([false, true]);
  expect(h.opens()).toBe("voice");
  expect(lib.timers).toHaveLength(0);
  h.destroy();
});

test("voice libraries that report no progress are named as installing; while they are only looked for, nothing claims to wait or to be ready", async () => {
  const lib = library({ ...ALL, [VOICE_LIBRARIES.id]: { state: "queued", bytes: 0 } });
  lib.view.helpers.push({ id: VOICE_LIBRARIES.id, label: VOICE_LIBRARIES.label, sizeMb: VOICE_LIBRARIES.sizeMb, license: VOICE_LIBRARIES.license });
  const { host, h } = open(lib.api, "voice");
  await settle();
  toLast(host);
  expect([part(host, "tools").dataset["at"], start(host).disabled]).toEqual(["unknown", true]);
  lib.view.states[VOICE_LIBRARIES.id] = { state: "downloading", bytes: 0 };
  await lib.tick();
  expect(part(host, "tools").textContent).toContain("Installing, a few minutes");
  lib.view.states[VOICE_LIBRARIES.id] = HAVE;
  await lib.tick();
  expect(start(host).disabled).toBe(false);
  h.destroy();
});

test("a failed part says so and Try again asks for it alone; an Engine that does not answer is named, not hidden", async () => {
  const lib = library({ [DEFAULT_STT]: HAVE, [EN]: { state: "failed", bytes: 0, detail: "exit 1" } });
  const { host, h } = open(lib.api, "voice");
  await settle();
  toLast(host);
  expect(title(host)).toBe("One part did not download");
  expect(host.querySelector(".ob-band")!.textContent).toContain("Pokka (one voice, 21 languages) stopped. Check the internet");
  expect(start(host).disabled).toBe(true);
  lib.setAnswer(() => ({ kind: "unreachable" }));
  host.querySelector<HTMLElement>(".ob-get")!.focus();
  click(host, ".ob-get");
  await settle();
  expect(lib.asked).toEqual([EN]);
  expect(host.querySelector<HTMLElement>(".ob-status .ob-problem[role=status]")!.textContent).toBe("Engine did not answer. Try again.");
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  expect(document.activeElement).toBe(part(host, "speak"));
  await lib.tick();
  expect(part(host, "speak").dataset["at"]).toBe("going");
  expect(document.activeElement).toBe(part(host, "speak"));
  lib.setAnswer(() => ({ kind: "unreachable" }));
  await lib.tick();
  expect(host.querySelector<HTMLElement>(".ob-parts .ob-problem[role=status]")!.textContent).toBe("Engine does not answer. I keep asking.");
  h.destroy();
});

test("Type for now finishes with the window while Talk stays the way, even if the voice arrives at that moment", async () => {
  const lib = library();
  const { host, h, done } = open(lib.api, "voice");
  await settle();
  toLast(host);
  typeFirst(host).click();
  expect(done).toHaveLength(1);
  expect(done[0]?.usage).toBe("voice");
  Object.assign(lib.view.states, ALL);
  await lib.tick();
  expect(h.opens()).toBe("keyboard");
  h.destroy();
});

test("Skip while Talk still waits for its voice opens the window", async () => {
  const { host, h } = open(library().api, "voice");
  await settle();
  click(host, ".ob-skip");
  expect(h.result().usage).toBe("voice");
  expect(h.opens()).toBe("keyboard");
  h.destroy();
});

test("Start never waits for Type, for a stored Talk that opens the window, or where nothing can be downloaded", async () => {
  const typed = open(library().api, "keyboard");
  await settle();
  toLast(typed.host);
  expect([start(typed.host).disabled, typed.host.querySelector(".ob-status")]).toEqual([false, null]);
  typed.h.setSettings({ usage: "voice" });
  expect(start(typed.host).disabled).toBe(false);
  typed.h.destroy();

  const stored = open(library().api);
  await settle();
  toLast(stored.host);
  stored.h.setSettings({ usage: "voice" });
  expect(stored.host.querySelector(".ob-status")).not.toBeNull();
  expect(start(stored.host).disabled).toBe(false);
  stored.h.destroy();

  for (const api of [library({}, false).api, undefined]) {
    const { host, h } = open(api, "voice");
    await settle();
    toLast(host);
    expect(start(host).disabled).toBe(false);
    expect(host.querySelector(".ob-get")).toBeNull();
    h.destroy();
  }
});

test("an Engine that is not up yet is asked again until it answers; closing onboarding stops the asking", async () => {
  const lib = library();
  lib.setAnswer(() => ({ kind: "unreachable" }));
  const { host, h } = open(lib.api, "voice");
  await settle();
  for (let i = 0; i < 40; i++) await lib.tick();
  expect(lib.loads()).toBe(41);
  lib.setAnswer(() => ({ kind: "ok", view: lib.view }));
  await lib.tick();
  expect(note(host)).toContain("2.1 GB");
  expect(lib.timers).toHaveLength(1);
  h.destroy();
  expect(lib.timers).toHaveLength(0);
});

test("the search keeps its words and the focus when the Engine's settings arrive", async () => {
  const { host, h } = open(library().api);
  click(host, ".ob-add");
  const field = host.querySelector<HTMLInputElement>(".ob-langsearch")!;
  field.value = "pol";
  field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  h.setSettings({ voice: { stt: DEFAULT_STT, tts: { default: EN, languages: {} } } });
  expect(document.activeElement).toBe(host.querySelector(".ob-langsearch"));
  expect(host.querySelector<HTMLInputElement>(".ob-langsearch")!.value).toBe("pol");
  h.destroy();
});

test("Continue with Talk already turns voice on, so it loads before Start; going back to Type takes that away only if voice was off", async () => {
  for (const wasOn of [false, true]) {
    const host = document.createElement("div");
    const sent: unknown[] = [];
    const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE, voiceModels: library(ALL).api }, { onDone: () => {}, onVoice: (_, way) => sent.push(way) });
    h.setSettings({ voiceOn: wasOn });
    click(host, ".ob-next");
    click(host, '.ob-mode[data-usage="voice"]');
    click(host, ".ob-next");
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

test("settings that arrive only after Talk was handed over are not mistaken for voice having been on", async () => {
  const host = document.createElement("div");
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE, voiceModels: library(ALL).api }, { onDone: () => {} });
  click(host, ".ob-next");
    click(host, '.ob-mode[data-usage="voice"]');
    click(host, ".ob-next");
  await settle();
  click(host, ".ob-next");
  h.setSettings({ voiceOn: true });
  click(host, ".ob-back");
  click(host, ".ob-back");
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(h.result().voiceOff).toBe(true);
});

test("late settings on the last step leave the focus on the same Download button", async () => {
  const lib = library({});
  const { host, h } = open(lib.api, "voice");
  await settle();
  toLast(host);
  const second = [...host.querySelectorAll<HTMLElement>(".ob-get")][1]!;
  second.focus();
  h.setSettings({ usage: "voice" });
  expect((document.activeElement as HTMLElement).dataset["part"]).toBe(second.dataset["part"]);
  expect(second.dataset["part"]).toBe("speak");
  h.destroy();
});
