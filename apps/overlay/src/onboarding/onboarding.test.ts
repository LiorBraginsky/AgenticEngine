import { afterEach, test, expect, jest, spyOn } from "bun:test";
import { renderOnboarding as render, type OnboardingHandle, type OnboardingResult } from "./onboarding.js";
import type { ConfirmedPicks, ShortcutWatch } from "./shortcut-check.js";
import type { VoiceChoice } from "./voice-choice.js";
import type { HotkeyProblems } from "../hotkeys/notes.js";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";
import { DEFAULT_HOTKEYS } from "../settings/types.js";

const opened: OnboardingHandle[] = [];
afterEach(() => { for (const h of opened.splice(0)) h.destroy(); });
const renderOnboarding: typeof render = (...args) => {
  const h = render(...args);
  opened.push(h);
  return h;
};

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}
const click = (host: HTMLElement, sel: string): void => host.querySelector<HTMLElement>(sel)!.click();
const step = (host: HTMLElement): string | null => host.querySelector(".onboarding-card")!.getAttribute("data-step");
const ONBOARDING_STEPS = 7;
const SHORTCUTS = 4;
const init = { presence: DEFAULT_PRESENCE, hotkeys: { ...DEFAULT_HOTKEYS } };
const voice: VoiceChoice = { add: [], remove: [] };
const CONFIRMED = { voiceOn: true as const, voice };
const walk = (host: HTMLElement, steps: number): void => { for (let i = 0; i < steps; i++) click(host, ".ob-next"); };
const toShortcuts = (host: HTMLElement): void => { while (step(host) !== String(SHORTCUTS)) click(host, ".ob-next"); };
const keyOf = (host: HTMLElement, id: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`[data-hotkey="${id}"]`)!;
const tileOf = (host: HTMLElement, id: string): Element => keyOf(host, id).parentElement!.parentElement!;
const shown = (host: HTMLElement): (string | null)[] => [...host.querySelectorAll("[data-hotkey]")].map((k) => k.textContent);
const problem = (host: HTMLElement, id: string): string | null => tileOf(host, id).querySelector("[role=status]")!.textContent;
const press = (host: HTMLElement, id: string, init: KeyboardEventInit): void => {
  keyOf(host, id).dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

function shell() {
  const asked: ConfirmedPicks[] = [];
  let tell: (problems: HotkeyProblems) => void = () => {};
  let watches = 0;
  let stopped = false;
  const watchShortcuts = (onAnswer: (problems: HotkeyProblems) => void): ShortcutWatch => {
    watches += 1;
    tell = onAnswer;
    return { ask: (confirmed) => { asked.push(confirmed); }, stop: () => { stopped = true; } };
  };
  return { watchShortcuts, asked, answer: (problems: HotkeyProblems) => tell(problems), watches: () => watches, stopped: () => stopped };
}

test("seven steps: hello, language, look, colour, shortcuts, memory, last; Continue walks them, nobody is asked to talk or type, and Start finishes", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  expect(host.querySelectorAll(".ob-dot").length).toBe(7);
  expect(host.querySelector(".ob-back")).toBeNull();
  const titles: (string | null | undefined)[] = [];
  for (let i = 0; i < ONBOARDING_STEPS; i++) {
    expect(step(host)).toBe(String(i));
    titles.push(host.querySelector(".ob-title")?.textContent);
    expect(host.querySelector(".ob-next")!.textContent).toBe(i === ONBOARDING_STEPS - 1 ? "Start" : "Continue");
    click(host, ".ob-next");
  }
  expect(titles).toEqual(["Hi, I'm Engine", "Which languages do we speak?", "How should I look?", "Pick your colour", "Two ways to call me", "What should Engine remember?", "Press ⌘⌃O and speak"]);
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, ...CONFIRMED, memory: { confirmed: true } });
});

test("Continue on the languages turns voice on, in one save with them; Skip before that leaves voice as it was", () => {
  for (const steps of [0, 1]) {
    const host = makeHost();
    let done: OnboardingResult | undefined;
    renderOnboarding(host, init, { onDone: (r) => { done = r; } });
    walk(host, steps);
    click(host, ".ob-skip");
    expect(done).toEqual({ pref: DEFAULT_PRESENCE });
  }
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const saves: ConfirmedPicks[] = [];
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onLanguages: (c) => saves.push(c) });
  walk(host, 2);
  expect(saves).toEqual([CONFIRMED]);
  click(host, ".ob-back");
  click(host, ".ob-back");
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, ...CONFIRMED });
});

test("the shortcuts step shows two tiles, each with what it does and its own shortcut; none of them is a choice", () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, hotkeys: { palette: "Alt+K", voice: "Control+Alt+J" } }, { onDone: () => {} });
  toShortcuts(host);
  expect(host.textContent).toContain("Press these anywhere on your Mac.");
  expect(host.textContent).toContain("Click a shortcut to change it.");
  expect(tileOf(host, "voice").textContent).toBe("Call the orbSpeak, and I answer out loud.⌃⌥J");
  expect(tileOf(host, "palette").textContent).toBe("Ask Engine…Open the paletteType, and I answer there.⌥K");
  expect(keyOf(host, "voice").getAttribute("aria-label")).toBe("Call the orb shortcut, now ⌃⌥J. Click to change.");
  expect(tileOf(host, "voice").querySelector(".presence")).not.toBeNull();
  expect(host.querySelector("[role=radio]")).toBeNull();
});

test("with Voice only there is no orb to call: the tile says Talk to me and shows the voice strip", () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, presence: { mode: "voice-only", character: "ember" } }, { onDone: () => {} });
  toShortcuts(host);
  expect(tileOf(host, "voice").textContent).toContain("Talk to me");
  expect(host.textContent).not.toContain("orb");
  expect(tileOf(host, "voice").querySelector(".presence")).toBeNull();
  expect(tileOf(host, "voice").querySelector(".ob-look-panel")).not.toBeNull();
  click(host, '[data-hotkey="palette"]');
  press(host, "palette", { code: "KeyO", metaKey: true, ctrlKey: true });
  expect(problem(host, "palette")).toBe("⌘⌃O is already Talk to me.");
});

test("a shortcut is changed on its tile: click it, press keys; the keys and the focus stay on it", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  toShortcuts(host);
  click(host, '[data-hotkey="voice"]');
  expect(keyOf(host, "voice").textContent).toBe("Press keys… (Esc)");
  press(host, "voice", { code: "KeyJ", altKey: true });
  expect(shown(host)).toEqual(["⌥J", "⌘⇧Space"]);
  expect(document.activeElement).toBe(keyOf(host, "voice"));
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, ...CONFIRMED, hotkeys: { voice: "Alt+J" } });
});

test("a shortcut: bare PageUp only for voice, Escape cancels, the other shortcut's keys are refused", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  toShortcuts(host);
  click(host, '[data-hotkey="palette"]');
  press(host, "palette", { code: "PageUp" });
  expect([problem(host, "voice"), problem(host, "palette")]).toEqual(["", "Hold ⌘, ⌃ or ⌥ with the key."]);
  press(host, "palette", { code: "Escape" });
  expect([problem(host, "palette"), shown(host)[1]]).toEqual(["", "⌘⇧Space"]);

  click(host, '[data-hotkey="voice"]');
  press(host, "voice", { code: "Space", metaKey: true, shiftKey: true });
  expect(problem(host, "voice")).toBe("⌘⇧Space is already Open the palette.");
  expect(h.result().hotkeys).toBeUndefined();
  click(host, '[data-hotkey="voice"]');
  press(host, "voice", { code: "PageUp" });
  expect([problem(host, "voice"), shown(host)[0]]).toEqual(["", "PgUp"]);
});

test("shortcuts recorded here survive the Engine's settings arriving later, also in the middle of a recording", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: () => {} });
  toShortcuts(host);
  click(host, '[data-hotkey="voice"]');
  press(host, "voice", { code: "KeyJ", altKey: true });
  h.setSettings({ hotkeys: { palette: "Alt+K", voice: "F5" } });
  expect(shown(host)).toEqual(["⌥J", "⌥K"]);
  click(host, '[data-hotkey="palette"]');
  h.setSettings({ hotkeys: { palette: "Alt+L", voice: "F5" } });
  expect(keyOf(host, "palette").textContent).toBe("Press keys… (Esc)");
  press(host, "palette", { code: "Escape" });
  expect(shown(host)).toEqual(["⌥J", "⌥L"]);
  expect(h.result().hotkeys).toEqual({ voice: "Alt+J" });
});

test("a shortcut taken by another app or not usable is told under its own tile when the step opens, and Continue stays open", () => {
  const host = makeHost();
  const s = shell();
  renderOnboarding(host, { ...init, watchShortcuts: s.watchShortcuts }, { onDone: () => {} });
  walk(host, SHORTCUTS - 1);
  expect(s.asked).toEqual([]);
  click(host, ".ob-next");
  expect(s.asked).toEqual([CONFIRMED]);
  s.answer({ voice: { accelerator: DEFAULT_HOTKEYS.voice, taken: true } });
  expect([problem(host, "voice"), problem(host, "palette")]).toEqual(["⌘⌃O is used by another app or by macOS. Pick another.", ""]);
  s.answer({ palette: { accelerator: DEFAULT_HOTKEYS.palette, taken: false } });
  expect([problem(host, "voice"), problem(host, "palette")]).toEqual(["", "⌘⇧Space can't be used as a shortcut."]);
  expect(host.querySelector<HTMLButtonElement>(".ob-next")!.disabled).toBe(false);
});

test("after a recording the shell is asked again with everything confirmed so far; an answer about other keys is not shown", () => {
  const host = makeHost();
  const s = shell();
  const h = renderOnboarding(host, { ...init, watchShortcuts: s.watchShortcuts }, { onDone: () => {} });
  toShortcuts(host);
  s.answer({ voice: { accelerator: DEFAULT_HOTKEYS.voice, taken: true } });
  click(host, '[data-hotkey="voice"]');
  press(host, "voice", { code: "KeyJ", altKey: true });
  expect(problem(host, "voice")).toBe("");
  expect(s.asked.at(-1)).toEqual({ ...CONFIRMED, hotkeys: { voice: "Alt+J" } });
  s.answer({ voice: { accelerator: DEFAULT_HOTKEYS.voice, taken: true } });
  expect(problem(host, "voice")).toBe("");
  s.answer({ voice: { accelerator: "Alt+J", taken: true } });
  expect(problem(host, "voice")).toBe("⌥J is used by another app or by macOS. Pick another.");
  expect([s.asked.length, s.watches(), s.stopped()]).toEqual([2, 1, false]);
  h.destroy();
  expect(s.stopped()).toBe(true);
});

test("a language changed after a shortcut was recorded is saved together with that shortcut", () => {
  const host = makeHost();
  const saves: ConfirmedPicks[] = [];
  renderOnboarding(host, init, { onDone: () => {}, onLanguages: (c) => saves.push(c) });
  toShortcuts(host);
  click(host, '[data-hotkey="palette"]');
  press(host, "palette", { code: "KeyK", altKey: true });
  while (step(host) !== "1") click(host, ".ob-back");
  click(host, ".ob-next");
  expect(saves.at(-1)).toEqual({ ...CONFIRMED, hotkeys: { palette: "Alt+K" } });
});

test("the last step never tells to press a voice shortcut that is known not to work", () => {
  const host = makeHost();
  const s = shell();
  renderOnboarding(host, { ...init, watchShortcuts: s.watchShortcuts }, { onDone: () => {} });
  walk(host, ONBOARDING_STEPS - 1);
  const head = (): string | null => host.querySelector(".ob-band")!.textContent;
  expect(head()).toBe("Press ⌘⌃O and speakMy voice is on this Mac.");
  expect(s.asked).toHaveLength(2);
  s.answer({ palette: { accelerator: DEFAULT_HOTKEYS.palette, taken: true } });
  expect(head()).toBe("Press ⌘⌃O and speakMy voice is on this Mac.");
  s.answer({ voice: { accelerator: DEFAULT_HOTKEYS.voice, taken: true } });
  expect(head()).toBe("You can start nowMy voice is on this Mac.");
  s.answer({});
  expect(head()).toBe("Press ⌘⌃O and speakMy voice is on this Mac.");
});

test("look step: pick a presence, preview follows, Start saves it", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const previews: PresencePref[] = [];
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onPrefChange: (p) => previews.push(p) });
  walk(host, 2);
  expect([...host.querySelectorAll<HTMLElement>(".ob-choice")].map((c) => c.dataset["choice"])).toEqual(["orb", "spirit", "mage", "chibi", "voice-only"]);
  click(host, '.ob-choice[data-choice="voice-only"]');
  expect(previews).toEqual([{ mode: "voice-only", character: "ember" }]);
  expect(host.querySelector('.ob-choice[data-choice="voice-only"]')!.getAttribute("aria-checked")).toBe("true");
  walk(host, ONBOARDING_STEPS - 2);
  expect(done).toEqual({ pref: { mode: "voice-only", character: "ember" }, ...CONFIRMED, memory: { confirmed: true } });
});

test("voice-only presence keeps the earlier character choice for later", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, presence: { mode: "orb", character: "bit" } }, { onDone: (r) => { done = r; } });
  walk(host, 2);
  click(host, '.ob-choice[data-choice="voice-only"]');
  click(host, ".ob-skip");
  expect(done?.pref).toEqual({ mode: "voice-only", character: "bit" });
});

test("back returns to the previous step", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, ".ob-back");
  expect(step(host)).toBe("0");
});

test("onRender fires after every redraw so the window can be resized", () => {
  const host = makeHost();
  let renders = 0;
  renderOnboarding(host, init, { onDone: () => {}, onRender: () => { renders += 1; } });
  expect(renders).toBe(1);
  click(host, ".ob-next");
  click(host, ".ob-back");
  expect(renders).toBe(3);
});

test("setPref from outside updates the shown pick and what Start saves", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  walk(host, 2);
  h.setPref({ mode: "voice-only", character: "bit" });
  expect(host.querySelector('.ob-choice[data-choice="voice-only"]')!.getAttribute("aria-checked")).toBe("true");
  expect(step(host)).toBe("2");
  click(host, ".ob-skip");
  expect(done?.pref).toEqual({ mode: "voice-only", character: "bit" });
});

test("the card is a redesign surface: ds root, no legacy card chrome", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  const card = host.querySelector(".onboarding-card")!;
  expect(card.classList.contains("ds")).toBe(true);
  expect(card.classList.contains("ds-glass")).toBe(true);
  expect(card.classList.contains("color-picker-widget")).toBe(false);
});

test("review: leaving a recording by clicking Continue still moves on (cancel does not redraw the card)", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  toShortcuts(host);
  const key = keyOf(host, "voice");
  key.click();
  const next = host.querySelector<HTMLElement>(".ob-next")!;
  key.dispatchEvent(new window.Event("blur"));
  expect(next.isConnected).toBe(true);
  expect(key.classList.contains("recording")).toBe(false);
  next.click();
  expect(step(host)).toBe(String(SHORTCUTS + 1));
});

test("after destroy (onboarding closed early) a late settings or look change draws nothing", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  const before = host.innerHTML;
  h.destroy();
  h.setPref({ mode: "voice-only", character: "bit" });
  h.setSettings({ hotkeys: { palette: "Alt+K", voice: "F5" } });
  expect(host.innerHTML).toBe(before);
});


test("the orb on the first page goes idle, listening, working (idle and listening two seconds, working four), round and round; leaving the page leaves only the next page's own orb moving", () => {
  jest.useFakeTimers();
  try {
    const host = makeHost();
    const h = renderOnboarding(host, init, { onDone: () => {} });
    const orb = host.querySelector<HTMLElement>(".ob-hero .presence")!;
    const seen = [orb.dataset["state"]];
    for (let i = 0; i < 6; i++) {
      jest.advanceTimersByTime(orb.dataset["state"] === "working" ? 3_999 : 1_999);
      expect(orb.dataset["state"]).toBe(seen.at(-1));
      jest.advanceTimersByTime(1);
      seen.push(orb.dataset["state"]);
    }
    expect(seen).toEqual(["idle", "listening", "working", "idle", "listening", "working", "idle"]);
    click(host, ".ob-next");
    expect(orb.isConnected).toBe(false);
    expect(jest.getTimerCount()).toBe(1);
    click(host, ".ob-back");
    expect(host.querySelector<HTMLElement>(".ob-hero .presence")!.dataset["state"]).toBe("idle");
    h.setPref({ mode: "voice-only", character: "bit" });
    expect(jest.getTimerCount()).toBe(1);
    h.destroy();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("with reduced motion the orb on the first page stays idle", () => {
  jest.useFakeTimers();
  const media = spyOn(window, "matchMedia").mockImplementation((query: string) => Object.assign(new window.EventTarget(), { matches: query.includes("reduced-motion"), media: query }) as unknown as MediaQueryList);
  try {
    const host = makeHost();
    const h = renderOnboarding(host, init, { onDone: () => {} });
    jest.advanceTimersByTime(10_000);
    expect(host.querySelector<HTMLElement>(".ob-hero .presence")!.dataset["state"]).toBe("idle");
    h.destroy();
  } finally {
    media.mockRestore();
    jest.useRealTimers();
  }
});
