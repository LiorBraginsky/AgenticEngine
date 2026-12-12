import { test, expect } from "bun:test";
import { renderOnboarding, ONBOARDING_STEPS, type OnboardingResult } from "./onboarding.js";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";
import { DEFAULT_HOTKEYS } from "../settings/types.js";

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}
const click = (host: HTMLElement, sel: string): void => host.querySelector<HTMLElement>(sel)!.click();
const step = (host: HTMLElement): string | null => host.querySelector(".onboarding-card")!.getAttribute("data-step");
const init = { presence: DEFAULT_PRESENCE, usage: "both" as const, hotkeys: { ...DEFAULT_HOTKEYS } };
/** The main-way cards: [usage, shortcut keycaps text, has the Main badge]. */
const ways = (host: HTMLElement): [string, string, boolean][] =>
  [...host.querySelectorAll<HTMLElement>(".ob-way")].map((w) => [
    w.dataset["usage"] ?? "",
    [...w.querySelectorAll(".ob-key .ds-key")].map((k) => k.textContent).join(""),
    w.querySelector(".ob-main") !== null,
  ]);
const checked = (host: HTMLElement, usage: string): string | null =>
  host.querySelector(`.ob-mode[data-usage="${usage}"]`)!.getAttribute("aria-checked");
const press = (host: HTMLElement, id: string, init: KeyboardEventInit): void => {
  host.querySelector(`.ob-key[data-hotkey="${id}"]`)!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
};

test("five steps: hello, mode, language, look, think; Continue walks them and Start finishes", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  expect(ONBOARDING_STEPS).toBe(5);
  expect(host.querySelectorAll(".ob-dot").length).toBe(5);
  expect(step(host)).toBe("0");
  expect(host.querySelector(".ob-back")).toBeNull();
  expect(host.querySelector(".ob-next")!.textContent).toBe("Continue");

  click(host, ".ob-next");
  expect(step(host)).toBe("1");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How will you mostly use me?");
  click(host, ".ob-next");
  expect(step(host)).toBe("2");
  expect(host.querySelector(".ob-title")!.textContent).toBe("Which language do we speak?");
  click(host, ".ob-next");
  expect(step(host)).toBe("3");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How should I look?");
  // Live test 2026-12-10: no look-switch hotkey is offered; the look changes in Settings.
  expect(host.textContent).not.toContain("⌘");
  expect(host.textContent).toContain("You can change this later in Settings.");
  click(host, ".ob-next");
  expect(step(host)).toBe("4");
  expect(host.querySelector(".ob-next")!.textContent).toBe("Start");
  click(host, ".ob-next");
  // The Engine's mode never arrived, so the shown one is only a default: nothing is written.
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
});

test("Continue never writes a main way: only a click is a pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  // The Engine's default ("both") reads as Type, whether voice is on or not.
  expect(checked(host, "keyboard")).toBe("true");
  h.setSettings({ usage: "both" });
  expect(checked(host, "keyboard")).toBe("true");
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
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

test("main-way step (ONB-04): Talk and Type, each with its own shortcut; the main shortcut follows the pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Control+Alt+J" } }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  expect(host.querySelector(".ob-modes")!.getAttribute("role")).toBe("radiogroup");
  // No "Both": both shortcuts are always shown (the user's own, not the defaults).
  expect(host.querySelector('.ob-mode[data-usage="both"]')).toBeNull();
  expect(ways(host)).toEqual([["voice", "⌃⌥J", false], ["keyboard", "⌥K", true]]);
  expect(checked(host, "keyboard")).toBe("true");

  click(host, '.ob-mode[data-usage="voice"]');
  expect(checked(host, "voice")).toBe("true");
  expect(checked(host, "keyboard")).toBe("false");
  // Lior 2026-12-10: the main shortcut now opens voice; the command window keeps the other one.
  expect(ways(host)).toEqual([["voice", "⌥K", true], ["keyboard", "⌃⌥J", false]]);
  // Back to Type: the shortcuts swap back.
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(ways(host)).toEqual([["voice", "⌃⌥J", false], ["keyboard", "⌥K", true]]);
  click(host, '.ob-mode[data-usage="voice"]');

  click(host, ".ob-skip");
  // Only the pick: main does the same swap on the Engine's current keys (usage.ts withChoice).
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, usage: "voice" });
});

test("with the defaults, Talk as main gets ⌘⇧Space; PageUp can't open the window, so it gets ⌥⇧Space", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="voice"]');
  expect(ways(host)).toEqual([["voice", "⌘⇧Space", true], ["keyboard", "⌥⇧Space", false]]);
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
  // Wraps around to the first.
  expect(checked(host, "voice")).toBe("true");
});

test("a shortcut is changed right on the card: click it, press keys; the card is not picked", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  expect(host.querySelector('.ob-key[data-hotkey="voice"]')!.classList.contains("recording")).toBe(true);
  // Clicking the shortcut is not a main-way pick.
  expect(checked(host, "keyboard")).toBe("true");
  press(host, "voice", { code: "KeyJ", altKey: true });
  expect(ways(host)).toEqual([["voice", "⌥J", false], ["keyboard", "⌘⇧Space", true]]);
  click(host, ".ob-skip");
  // Only the changed shortcut, by card, and no main way (none was picked).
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
  // Refocused onto the shortcut that was being changed.
  expect(document.activeElement).toBe(host.querySelector('.ob-key[data-hotkey="voice"]'));
});

test("a shortcut recorded on a card stays on it when the main way changes; the round trip restores the rest", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, usage: "keyboard" }, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, '.ob-key[data-hotkey="voice"]');
  press(host, "voice", { code: "F5" });
  expect(ways(host)).toEqual([["voice", "F5", false], ["keyboard", "⌘⇧Space", true]]);
  click(host, '.ob-mode[data-usage="voice"]');
  // Review: a bare key recorded for Talk is never moved onto the window and lost.
  expect(ways(host)).toEqual([["voice", "F5", true], ["keyboard", "⌥⇧Space", false]]);
  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(ways(host)).toEqual([["voice", "F5", false], ["keyboard", "⌘⇧Space", true]]);
  expect(h.result().hotkeys).toEqual({ voice: "F5" });

  // Defaults, no recording: Talk and back again ends where it began (PageUp comes back).
  const plain = makeHost();
  renderOnboarding(plain, { ...init, usage: "keyboard" }, { onDone: () => {} });
  click(plain, ".ob-next");
  click(plain, '.ob-mode[data-usage="voice"]');
  click(plain, '.ob-mode[data-usage="keyboard"]');
  expect(ways(plain)).toEqual([["voice", "PgUp", false], ["keyboard", "⌘⇧Space", true]]);
});

test("review: a recorded shortcut that would collide after the swap never puts both on one key", () => {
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
  // Late: the Engine says the stored way is already Talk.
  h.setSettings({ usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } });
  expect(ways(host)).toEqual([["voice", "⌥J", true], ["keyboard", "⌥⇧Space", false]]);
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
  expect(host.querySelector('.ob-way[data-usage="keyboard"] .ob-mode-blurb')?.textContent).toBe("Command window");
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
  click(host, ".ob-next");
  click(host, ".ob-next");
  expect(done).toEqual({ pref: { mode: "voice-only", character: "ember" } });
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
  expect(ways(host)).toEqual([["voice", "⌥J", false], ["keyboard", "⌥K", true]]);
  click(host, '.ob-mode[data-usage="voice"]');
  h.setSettings({ usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Alt+J" } });
  expect(checked(host, "voice")).toBe("true");
  click(host, ".ob-skip");
  expect(done?.usage).toBe("voice");
});

test("last step offers 'how I think' only when wired, and it hands over the picks", () => {
  const plain = makeHost();
  renderOnboarding(plain, init, { onDone: () => {} });
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(plain, ".ob-next");
  expect(plain.querySelector(".ob-setup")).toBeNull();

  const host = makeHost();
  let setup: OnboardingResult | undefined;
  let done = false;
  renderOnboarding(host, init, { onDone: () => { done = true; }, onSetupThinking: (r) => { setup = r; } });
  expect(host.querySelector(".ob-setup")).toBeNull(); // not on the first step
  click(host, ".ob-next");
  click(host, '.ob-mode[data-usage="keyboard"]');
  for (let i = 2; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  click(host, ".ob-setup");
  expect(setup).toEqual({ pref: DEFAULT_PRESENCE, usage: "keyboard" });
  expect(done).toBe(false);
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
  // The Engine's value is shown but is not the user's pick: nothing to write back.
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
  // "both" reads as Type.
  expect(checked(host, "keyboard")).toBe("true");
  const blurbs = (): (string | null)[] => [...host.querySelectorAll(".ob-way .ob-mode-blurb")].map((b) => b.textContent);
  // Live test 2026-12-12: a "voice is off" note on the Talk card made the cards jump on a pick.
  expect(blurbs()).toEqual(["Small pill, just talk", "Command window"]);
  click(host, '.ob-mode[data-usage="voice"]');
  expect(blurbs()).toEqual(["Small pill, just talk", "Command window"]);
  click(host, ".ob-skip");
  expect(done?.usage).toBe("voice");

  // Review: Talk already the stored main way: clicking Talk is still a pick (it turns voice on).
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
  const last = (host: HTMLElement): void => { for (let i = 0; i < 4; i++) click(host, ".ob-next"); };
  const hint = (host: HTMLElement): [string, string] => {
    const p = host.querySelector<HTMLElement>(".ob-open")!;
    return [p.dataset["usage"] ?? "", [...p.querySelectorAll(".ds-key")].map((k) => k.textContent).join("")];
  };
  const typeHost = makeHost();
  renderOnboarding(typeHost, init, { onDone: () => {} });
  last(typeHost);
  expect(hint(typeHost)).toEqual(["keyboard", "⌘⇧Space"]);
  expect(typeHost.querySelector(".ob-open")!.textContent).toContain("opens my window any time. Start opens it now.");

  // Talk picked: the main shortcut moved to voice, and the hint follows it.
  const talkHost = makeHost();
  renderOnboarding(talkHost, init, { onDone: () => {} });
  click(talkHost, ".ob-next");
  click(talkHost, '.ob-mode[data-usage="voice"]');
  for (let i = 0; i < 3; i++) click(talkHost, ".ob-next");
  expect(hint(talkHost)).toEqual(["voice", "⌘⇧Space"]);
  expect(talkHost.querySelector(".ob-open")!.textContent).toContain("starts a talk any time. Start begins the first one now.");

  // Talk stored but not picked here (onboarding shown again): Start opens the window, not the mic.
  const again = makeHost();
  renderOnboarding(again, { ...init, usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } }, { onDone: () => {} });
  last(again);
  expect(hint(again)).toEqual(["voice", "⌘⇧Space"]);
  expect(again.querySelector(".ob-open")!.textContent).toContain("starts a talk any time. Start opens my window now.");

  // A shortcut recorded on the Type card is the one shown.
  const custom = makeHost();
  renderOnboarding(custom, { ...init, hotkeys: { ...DEFAULT_HOTKEYS, palette: "Alt+K" } }, { onDone: () => {} });
  last(custom);
  expect(hint(custom)).toEqual(["keyboard", "⌥K"]);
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

// ── Preferred language (Lior 2026-12-11) ──────────────────────────────────
const toLanguage = (host: HTMLElement): void => { click(host, ".ob-next"); click(host, ".ob-next"); };
const langChecked = (host: HTMLElement): string[] =>
  [...host.querySelectorAll<HTMLElement>('.ob-lang[aria-checked="true"]')].map((b) => b.dataset["language"] ?? "");

test("language step: three languages in their own names; a click picks one and Continue hands it over at once", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const early: string[] = [];
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onLanguage: (l) => early.push(l) });
  toLanguage(host);
  expect([...host.querySelectorAll(".ob-lang .ob-mode-name")].map((n) => n.textContent)).toEqual(["Українська", "English", "Русский"]);
  expect(langChecked(host)).toEqual([]);
  click(host, '.ob-lang[data-language="uk"]');
  expect(langChecked(host)).toEqual(["uk"]);
  expect(early).toEqual([]); // a pick alone does not download: moving on does
  click(host, ".ob-next");
  expect(early).toEqual(["uk"]);
  click(host, ".ob-next");
  click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, language: "uk" });
});

test("language step: the system's language is shown; Continue confirms it, Skip does not", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const early: string[] = [];
  renderOnboarding(host, { ...init, suggestedLanguage: "en" }, { onDone: (r) => { done = r; }, onLanguage: (l) => early.push(l) });
  toLanguage(host);
  expect(langChecked(host)).toEqual(["en"]);
  click(host, ".ob-next");
  expect(early).toEqual(["en"]);
  click(host, ".ob-skip");
  expect(done?.language).toBe("en");

  const skipped = makeHost();
  let r2: OnboardingResult | undefined;
  renderOnboarding(skipped, { ...init, suggestedLanguage: "en" }, { onDone: (r) => { r2 = r; }, onLanguage: () => { throw new Error("no download on Skip"); } });
  toLanguage(skipped);
  click(skipped, ".ob-skip");
  expect(r2).toEqual({ pref: DEFAULT_PRESENCE });
});

test("language step: no language shown, Continue picks nothing; the first radio still takes Tab", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onLanguage: () => { throw new Error("nothing to download"); } });
  toLanguage(host);
  expect(host.querySelector<HTMLElement>('.ob-lang[data-language="uk"]')!.tabIndex).toBe(0);
  expect(host.querySelector<HTMLElement>('.ob-lang[data-language="en"]')!.tabIndex).toBe(-1);
  for (let i = 2; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
});

test("language step: arrow keys move the pick; the download size comes from the Engine's catalogue", () => {
  const host = makeHost();
  const h = renderOnboarding(host, { ...init, suggestedLanguage: "uk" }, { onDone: () => {} });
  toLanguage(host);
  expect(host.querySelector(".ob-hint")!.textContent).toContain("Downloads voice models once");
  const m = (id: string, sizeMb: number) => ({ id, stage: "stt" as const, label: id, languages: [], sizeMb, license: "x", isDefault: false });
  h.setSettings({ voiceModels: [m("parakeet-tdt-0.6b-v3-uk", 2510), m("holos-uk", 540)] });
  expect(host.querySelector(".ob-hint")!.textContent).toContain("about 3.1 GB of voice models");
  host.querySelector('.ob-lang[data-language="uk"]')!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(langChecked(host)).toEqual(["en"]);
  expect(document.activeElement?.getAttribute("data-language")).toBe("en");
  // English's models are not in this catalogue: no made-up size.
  expect(host.querySelector(".ob-hint")!.textContent).toContain("Downloads voice models once");
});
