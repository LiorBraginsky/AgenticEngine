import { afterEach, test, expect, jest, spyOn } from "bun:test";
import { renderOnboarding as render, type OnboardingHandle, type OnboardingResult } from "./onboarding.js";
import type { VoiceChoice } from "./voice-choice.js";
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
const init = { presence: DEFAULT_PRESENCE, usage: "both" as const, hotkeys: { ...DEFAULT_HOTKEYS } };
const voice: VoiceChoice = { add: [], remove: [] };
const ways = (host: HTMLElement): [string, string][] =>
  [...host.querySelectorAll<HTMLElement>(".ob-way")].map((w) => [
    w.dataset["usage"] ?? "",
    [...w.querySelectorAll(".ob-key .ds-key")].map((k) => k.textContent).join(""),
  ]);
const checked = (host: HTMLElement, usage: string): string | null =>
  host.querySelector(`.ob-mode[data-usage="${usage}"]`)!.getAttribute("aria-checked");
const press = (host: HTMLElement, id: string, init: KeyboardEventInit): void => {
  host.querySelector(`.ob-key[data-hotkey="${id}"]`)!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

test("seven steps: hello, mode, language, look, colour, memory, think; Continue walks them and Start finishes", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  expect(host.querySelectorAll(".ob-dot").length).toBe(7);
  expect(step(host)).toBe("0");
  expect(host.querySelector(".ob-back")).toBeNull();
  expect(host.querySelector(".ob-next")!.textContent).toBe("Continue");

  click(host, ".ob-next");
  expect(step(host)).toBe("1");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How will you mostly use me?");
  click(host, ".ob-next");
  expect(step(host)).toBe("2");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Which languages do we speak?");
  click(host, ".ob-next");
  expect(step(host)).toBe("3");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How should I look?");
  expect(host.textContent).not.toContain("⌘");
  expect(host.textContent).toContain("You can change this later in Settings.");
  click(host, ".ob-next");
  expect(step(host)).toBe("4");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Pick your colour");
  click(host, ".ob-next");
  expect(step(host)).toBe("5");
  expect(host.querySelector(".ob-title")!.textContent).toBe("What should Engine remember?");
  click(host, ".ob-next");
  expect(step(host)).toBe("6");
  expect(host.querySelector(".ob-next")!.textContent).toBe("Start");
  click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, voice, memory: { confirmed: true } });
});

test("Continue never writes a main way: only a click is a pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  expect(checked(host, "keyboard")).toBe("true");
  h.setSettings({ usage: "both" });
  expect(checked(host, "keyboard")).toBe("true");
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, voice, memory: { confirmed: true } });
});

test("Skip before or on the main-way step reports nothing", () => {
  for (const steps of [0, 1]) {
    const host = makeHost();
    let done: OnboardingResult | undefined;
    renderOnboarding(host, init, { onDone: (r) => { done = r; } });
    for (let i = 0; i < steps; i++) click(host, ".ob-next");
    click(host, ".ob-skip");
    expect(done).toEqual({ pref: DEFAULT_PRESENCE });
  }
});

test("main-way step (ONB-04): Talk and Type, each with its own shortcut; the pick moves nothing but the selection", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Control+Alt+J" } }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  expect(host.querySelector(".ob-modes")!.getAttribute("role")).toBe("radiogroup");
  expect(host.querySelector('.ob-mode[data-usage="both"]')).toBeNull();
  expect(ways(host)).toEqual([["voice", "⌃⌥J"], ["keyboard", "⌥K"]]);
  expect(checked(host, "keyboard")).toBe("true");

  click(host, '.ob-mode[data-usage="voice"]');
  expect(checked(host, "voice")).toBe("true");
  expect(checked(host, "keyboard")).toBe("false");
  expect(ways(host)).toEqual([["voice", "⌃⌥J"], ["keyboard", "⌥K"]]);
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(ways(host)).toEqual([["voice", "⌃⌥J"], ["keyboard", "⌥K"]]);
  click(host, '.ob-mode[data-usage="voice"]');

  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, usage: "voice" });
});

test("with the defaults, picking Talk keeps ⌘⌃O for talk and ⌘⇧Space for the window", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="voice"]');
  expect(ways(host)).toEqual([["voice", "⌘⌃O"], ["keyboard", "⌘⇧Space"]]);
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, usage: "voice" });
});

test("main-way radios move with the arrow keys, like a native radio group", () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } }, { onDone: () => {} });
  click(host, ".ob-next");
  const voice = host.querySelector<HTMLElement>('.ob-mode[data-usage="voice"]')!;
  expect(voice.tabIndex).toBe(0);
  expect(host.querySelector<HTMLElement>('.ob-mode[data-usage="keyboard"]')!.tabIndex).toBe(-1);
  voice.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }) as unknown as Event, { key: "ArrowDown" }));
  expect(checked(host, "keyboard")).toBe("true");
  expect(document.activeElement).toBe(host.querySelector('.ob-mode[data-usage="keyboard"]'));
  host.querySelector<HTMLElement>('.ob-mode[data-usage="keyboard"]')!
    .dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }) as unknown as Event, { key: "ArrowDown" }));
  expect(checked(host, "voice")).toBe("true");
});

test("a shortcut is changed right on the card: click it, press keys; the card is not picked", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  expect(host.querySelector('.ob-key[data-hotkey="voice"]')!.classList.contains("recording")).toBe(true);
  expect(checked(host, "keyboard")).toBe("true");
  press(host, "voice", { code: "KeyJ", altKey: true });
  expect(ways(host)).toEqual([["voice", "⌥J"], ["keyboard", "⌘⇧Space"]]);
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, hotkeys: { voice: "Alt+J" } });
});

test("a shortcut: bare PageUp only for voice, Escape cancels, the other shortcut's keys are refused", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="palette"]');
  press(host, "palette", { code: "PageUp" });
  expect(host.querySelector('.ob-way[data-usage="keyboard"] .ob-problem')?.textContent).toBe("Hold ⌘, ⌃ or ⌥ with the key.");
  press(host, "palette", { code: "Escape" });
  expect(host.querySelector('.ob-key[data-hotkey="palette"]')!.classList.contains("recording")).toBe(false);
  expect(ways(host)[1]?.[1]).toBe("⌘⇧Space");

  click(host, '.ob-key[data-hotkey="voice"]');
  press(host, "voice", { code: "Space", metaKey: true, shiftKey: true });
  expect(host.querySelector('.ob-way[data-usage="voice"] .ob-problem')?.textContent).toBe("⌘⇧Space is already Open Engine.");
  expect(h.result().hotkeys).toBeUndefined();
  expect(document.activeElement).toBe(host.querySelector('.ob-key[data-hotkey="voice"]'));
});

test("a shortcut recorded on a card stays on it when the pick changes, and so does the other one", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  press(host, "voice", { code: "F5" });
  expect(ways(host)).toEqual([["voice", "F5"], ["keyboard", "⌘⇧Space"]]);
  click(host, '.ob-mode[data-usage="voice"]');
  expect(ways(host)).toEqual([["voice", "F5"], ["keyboard", "⌘⇧Space"]]);
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(ways(host)).toEqual([["voice", "F5"], ["keyboard", "⌘⇧Space"]]);
  expect(h.result().hotkeys).toEqual({ voice: "F5" });

  const plain = makeHost();
  renderOnboarding(plain, { ...init, usage: "keyboard" }, { onDone: () => {} });
  click(plain, ".ob-next");
  click(plain, '.ob-mode[data-usage="voice"]');
  click(plain, '.ob-mode[data-usage="keyboard"]');
  expect(ways(plain)).toEqual([["voice", "⌘⌃O"], ["keyboard", "⌘⇧Space"]]);
});

test("review: a recorded shortcut that matches an old default never puts both on one key", () => {
  const host = makeHost();
  renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="palette"]');
  press(host, "palette", { code: "Space", altKey: true, shiftKey: true });
  click(host, '.ob-mode[data-usage="voice"]');
  const [voice, keyboard] = ways(host);
  expect(voice?.[1]).not.toBe(keyboard?.[1]);
});

test("a shortcut changed here survives the Engine's settings arriving later", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  press(host, "voice", { code: "KeyJ", altKey: true });
  h.setSettings({ hotkeys: { palette: "Alt+K", voice: "F5" } });
  expect(ways(host).map((w) => w[1])).toEqual(["⌥J", "⌥K"]);
  expect(h.result().hotkeys).toEqual({ voice: "Alt+J" });
});

test("review: a shortcut recorded before the Engine's settings arrive stays on the card it was recorded on", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="voice"]');
  click(host, '.ob-key[data-hotkey="voice"]');
  press(host, "voice", { code: "KeyJ", altKey: true });
  h.setSettings({ usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } });
  expect(ways(host)).toEqual([["voice", "⌥J"], ["keyboard", "⌥⇧Space"]]);
  expect(h.result().hotkeys).toEqual({ voice: "Alt+J" });
});

test("review: the Engine's settings arriving while a shortcut is being recorded don't drop the keys", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  h.setSettings({ hotkeys: { palette: "Alt+K", voice: "F5" } });
  press(host, "voice", { code: "KeyJ", altKey: true });
  expect(ways(host).map((w) => w[1])).toEqual(["⌥J", "⌥K"]);
});

test("review: an invalid-key message goes away when recording is cancelled", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="palette"]');
  press(host, "palette", { code: "PageUp" });
  expect(host.querySelector('.ob-way[data-usage="keyboard"] .ob-problem')).not.toBeNull();
  press(host, "palette", { code: "Escape" });
  expect(host.querySelector('.ob-way[data-usage="keyboard"] .ob-problem')).toBeNull();
  expect(host.querySelector('.ob-way[data-usage="keyboard"] .ob-mode-blurb')?.textContent).toBe("Opens a window. Write, and I answer there.");
});

test("look step: pick a presence, preview follows, Start saves it", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const previews: PresencePref[] = [];
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onPrefChange: (p) => previews.push(p) });
  for (let i = 0; i < 3; i++) click(host, ".ob-next");
  expect([...host.querySelectorAll<HTMLElement>(".ob-choice")].map((c) => c.dataset["choice"])).toEqual(["orb", "voice-only"]);
  click(host, '.ob-choice[data-choice="voice-only"]');
  expect(previews).toEqual([{ mode: "voice-only", character: "ember" }]);
  expect(host.querySelector('.ob-choice[data-choice="voice-only"]')!.getAttribute("aria-checked")).toBe("true");
  for (let i = 3; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(done).toEqual({ pref: { mode: "voice-only", character: "ember" }, voice, memory: { confirmed: true } });
});

test("voice-only presence keeps the earlier character choice for later", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, presence: { mode: "orb", character: "bit" } }, { onDone: (r) => { done = r; } });
  for (let i = 0; i < 3; i++) click(host, ".ob-next");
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
  click(host, '.ob-mode[data-usage="voice"]');
  click(host, ".ob-back");
  expect(renders).toBe(4);
});

test("setPref from outside updates the shown pick and what Start saves", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  for (let i = 0; i < 3; i++) click(host, ".ob-next");
  h.setPref({ mode: "voice-only", character: "bit" });
  expect(host.querySelector('.ob-choice[data-choice="voice-only"]')!.getAttribute("aria-checked")).toBe("true");
  expect(step(host)).toBe("3");
  click(host, ".ob-skip");
  expect(done?.pref).toEqual({ mode: "voice-only", character: "bit" });
});

test("setSettings fills in the Engine's hotkeys and main way, but never overrides the user's pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  h.setSettings({ usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Alt+J" } });
  expect(checked(host, "keyboard")).toBe("true");
  expect(ways(host)).toEqual([["voice", "⌥J"], ["keyboard", "⌥K"]]);
  click(host, '.ob-mode[data-usage="voice"]');
  h.setSettings({ usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Alt+J" } });
  expect(checked(host, "voice")).toBe("true");
  click(host, ".ob-skip");
  expect(done?.usage).toBe("voice");
});

test("Skip on the first step reports no mode, even with the Engine's mode loaded", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  h.setSettings({ usage: "keyboard" });
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
});

test("settings arriving on the mode step keep keyboard focus on the radio", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  host.querySelector<HTMLElement>('.ob-mode[data-usage="keyboard"]')!.focus();
  h.setSettings({ usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } });
  expect(document.activeElement).toBe(host.querySelector('.ob-mode[data-usage="voice"]'));
});

test("the card is a redesign surface: ds root, no legacy card chrome", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  const card = host.querySelector(".onboarding-card")!;
  expect(card.classList.contains("ds")).toBe(true);
  expect(card.classList.contains("ds-glass")).toBe(true);
  expect(card.classList.contains("color-picker-widget")).toBe(false);
});

test("result() gives the picks as they stand, from the Engine until the user picks", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: () => {} });
  expect(h.result()).toEqual({ pref: DEFAULT_PRESENCE });
  h.setSettings({ usage: "keyboard" });
  expect(h.result().usage).toBeUndefined();
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="voice"]');
  expect(h.result().usage).toBe("voice");
});

test("the cards keep their text whatever is picked (no note that comes and goes); clicking the stored way is a pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  h.setSettings({ usage: "both" });
  expect(checked(host, "keyboard")).toBe("true");
  const blurbs = (): (string | null)[] => [...host.querySelectorAll(".ob-way .ob-mode-blurb")].map((b) => b.textContent);
  expect(blurbs()).toEqual(["Turns voice on. Speak, and I answer out loud.", "Opens a window. Write, and I answer there."]);
  click(host, '.ob-mode[data-usage="voice"]');
  expect(blurbs()).toEqual(["Turns voice on. Speak, and I answer out loud.", "Opens a window. Write, and I answer there."]);
  click(host, ".ob-skip");
  expect(done?.usage).toBe("voice");

  const t = makeHost();
  let tDone: OnboardingResult | undefined;
  const th = renderOnboarding(t, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { tDone = r; } });
  click(t, ".ob-next");
  th.setSettings({ usage: "voice" });
  expect(checked(t, "voice")).toBe("true");
  click(t, '.ob-mode[data-usage="voice"]');
  click(t, ".ob-skip");
  expect(tDone?.usage).toBe("voice");
});

test("the last step says what Start opens and which shortcut brings the main way back", () => {
  const last = (host: HTMLElement): void => { for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next"); };
  const keys = (host: HTMLElement): string => [...host.querySelectorAll(".ob-open .ds-key")].map((k) => k.textContent).join("");
  const typeHost = makeHost();
  renderOnboarding(typeHost, init, { onDone: () => {} });
  last(typeHost);
  expect(keys(typeHost)).toBe("⌘⇧Space");
  expect(typeHost.querySelector(".ob-open")!.textContent).toContain("opens my window any time. Start opens it now.");

  const talkHost = makeHost();
  renderOnboarding(talkHost, init, { onDone: () => {} });
  click(talkHost, ".ob-next");
  click(talkHost, '.ob-mode[data-usage="voice"]');
  for (let i = 2; i < ONBOARDING_STEPS; i++) click(talkHost, ".ob-next");
  expect(talkHost.querySelector(".ob-band")!.textContent).toBe("Press ⌘⌃O and speakMy voice is on this Mac. Start begins our first talk now.");

  const again = makeHost();
  renderOnboarding(again, { ...init, usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } }, { onDone: () => {} });
  last(again);
  expect(again.querySelector(".ob-band")!.textContent).toBe("Press ⌘⇧Space and speakMy voice is on this Mac. Start opens my window now.");

  const custom = makeHost();
  renderOnboarding(custom, { ...init, hotkeys: { ...DEFAULT_HOTKEYS, palette: "Alt+K" } }, { onDone: () => {} });
  last(custom);
  expect(keys(custom)).toBe("⌥K");
});

test("review: leaving a recording by clicking Continue still moves on (cancel does not redraw the card)", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  const key = host.querySelector<HTMLButtonElement>('.ob-key[data-hotkey="voice"]')!;
  key.click();
  const next = host.querySelector<HTMLElement>(".ob-next")!;
  key.dispatchEvent(new window.Event("blur"));
  expect(next.isConnected).toBe(true);
  expect(key.classList.contains("recording")).toBe(false);
  next.click();
  expect(step(host)).toBe("2");
});

test("after destroy (onboarding closed early) a late settings or look change draws nothing", () => {
  const host = makeHost();
  const h = renderOnboarding(host, init, { onDone: () => {} });
  const before = host.innerHTML;
  h.destroy();
  h.setPref({ mode: "voice-only", character: "bit" });
  h.setSettings({ usage: "voice" });
  expect(host.innerHTML).toBe(before);
});


test("the orb on the first page goes idle, listening, working (idle and listening two seconds, working four), round and round; leaving the page stops it", () => {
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
    expect(jest.getTimerCount()).toBe(0);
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

test("the last step says when the shortcut is taken, and how to open Engine without it", async () => {
  const asked: unknown[] = [];
  const lastLine = async (accelerator: string): Promise<string | null> => {
    const host = makeHost();
    const checked = Promise.withResolvers<void>();
    renderOnboarding(host, { ...init, checkShortcuts: (picks) => {
      asked.push(picks);
      return Promise.resolve({ palette: { accelerator, taken: true } }).finally(() => { checked.resolve(); });
    } }, { onDone: () => {} });
    for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
    await checked.promise;
    await Promise.resolve();
    return host.querySelector(".ob-open")!.textContent;
  };
  expect(await lastLine("CommandOrControl+Shift+Space")).toBe("⌘⇧Space is used by another app or by macOS. Pick another in Settings → General, or choose Open Engine in the menu bar.");
  expect(await lastLine("Alt+K")).toContain("opens my window any time.");
  expect(asked).toEqual([{}, {}]);
});

test("for a person who talks, the last step names the shortcut only when it is taken", async () => {
  const host = makeHost();
  const checked = Promise.withResolvers<void>();
  renderOnboarding(host, { ...init, checkShortcuts: () =>
    Promise.resolve({ voice: { accelerator: DEFAULT_HOTKEYS.voice, taken: true } }).finally(() => { checked.resolve(); }) }, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="voice"]');
  for (let i = 2; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(host.querySelector(".ob-open")).toBeNull();
  await checked.promise;
  await Promise.resolve();
  expect(host.querySelector(".ob-open")!.textContent).toContain("is used by another app or by macOS");
});
