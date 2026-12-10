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
/** Shortcut rows shown on the mode step: [label, keycaps text]. */
const shortcutRows = (host: HTMLElement): [string, string][] =>
  [...host.querySelectorAll(".ob-shortcuts .ds-row")].map((r) => [
    r.querySelector(".ds-row-label")!.textContent ?? "",
    [...r.querySelectorAll(".ds-key")].map((k) => k.textContent).join(""),
  ]);

test("four steps: hello, mode, look, think; Continue walks them and Start finishes", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  expect(ONBOARDING_STEPS).toBe(4);
  expect(host.querySelectorAll(".ob-dot").length).toBe(4);
  expect(step(host)).toBe("0");
  expect(host.querySelector(".ob-back")).toBeNull();
  expect(host.querySelector(".ob-next")!.textContent).toBe("Continue");

  click(host, ".ob-next");
  expect(step(host)).toBe("1");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How do you want to use me?");
  click(host, ".ob-next");
  expect(step(host)).toBe("2");
  expect(host.querySelector(".ob-title")!.textContent).toBe("How should I look?");
  // Live test 2026-12-10: no look-switch hotkey is offered; the look changes in Settings.
  expect(host.textContent).not.toContain("⌘");
  expect(host.textContent).toContain("You can change this later in Settings.");
  click(host, ".ob-next");
  expect(step(host)).toBe("3");
  expect(host.querySelector(".ob-next")!.textContent).toBe("Start");
  click(host, ".ob-next");
  // The Engine's mode never arrived, so the shown one is only a default: nothing is written.
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
});

test("Continue never writes a mode: only a click is a pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  // The daemon's default before the Engine answers.
  expect(host.querySelector('.ob-mode[data-usage="both"]')!.getAttribute("aria-checked")).toBe("true");
  h.setSettings({ usage: "both", voiceOn: true });
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE });
});

test("Skip before or on the mode step reports no mode", () => {
  for (const steps of [0, 1]) {
    const host = makeHost();
    let done: OnboardingResult | undefined;
    renderOnboarding(host, init, { onDone: (r) => { done = r; } });
    for (let i = 0; i < steps; i++) click(host, ".ob-next");
    click(host, ".ob-skip");
    expect(done).toEqual({ pref: DEFAULT_PRESENCE });
  }
});

test("mode step (ONB-04): one radio per mode, and the shortcuts shown follow the pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, hotkeys: { palette: "Alt+K", voice: "Control+Alt+J" } }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  const modes = [...host.querySelectorAll<HTMLElement>(".ob-mode")];
  expect(modes.map((m) => m.dataset["usage"])).toEqual(["keyboard", "voice", "both"]);
  expect(host.querySelector(".ob-modes")!.getAttribute("role")).toBe("radiogroup");
  expect(host.querySelector('.ob-mode[data-usage="both"]')!.getAttribute("aria-checked")).toBe("true");
  // The user's own hotkeys, not the defaults.
  expect(shortcutRows(host)).toEqual([["Open Engine", "⌥K"], ["Talk to Engine", "⌃⌥J"]]);

  click(host, '.ob-mode[data-usage="keyboard"]');
  expect(host.querySelector('.ob-mode[data-usage="keyboard"]')!.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector('.ob-mode[data-usage="both"]')!.getAttribute("aria-checked")).toBe("false");
  expect(shortcutRows(host)).toEqual([["Open Engine", "⌥K"]]);

  click(host, '.ob-mode[data-usage="voice"]');
  // The palette hotkey stays on in every mode, so it is shown too.
  expect(shortcutRows(host)).toEqual([["Open Engine", "⌥K"], ["Talk to Engine", "⌃⌥J"]]);

  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, usage: "voice" });
});

test("mode radios move with the arrow keys, like a native radio group", () => {
  const host = makeHost();
  renderOnboarding(host, init, { onDone: () => {} });
  click(host, ".ob-next");
  const both = host.querySelector<HTMLElement>('.ob-mode[data-usage="both"]')!;
  expect(both.tabIndex).toBe(0);
  expect(host.querySelector<HTMLElement>('.ob-mode[data-usage="voice"]')!.tabIndex).toBe(-1);
  both.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }) as unknown as Event, { key: "ArrowDown" }));
  // Wraps around to the first.
  expect(host.querySelector('.ob-mode[data-usage="keyboard"]')!.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(host.querySelector('.ob-mode[data-usage="keyboard"]'));
});

test("look step: pick a presence, preview follows, Start saves it", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const previews: PresencePref[] = [];
  renderOnboarding(host, init, { onDone: (r) => { done = r; }, onPrefChange: (p) => previews.push(p) });
  click(host, ".ob-next");
  click(host, ".ob-next");
  expect(host.querySelectorAll(".ob-choice").length).toBe(4);
  click(host, '.ob-choice[data-choice="bit"]');
  expect(previews).toEqual([{ mode: "character", character: "bit" }]);
  expect(host.querySelector('.ob-choice[data-choice="bit"]')!.getAttribute("aria-checked")).toBe("true");
  click(host, ".ob-next");
  click(host, ".ob-next");
  expect(done).toEqual({ pref: { mode: "character", character: "bit" } });
});

test("voice-only presence keeps the earlier character choice for later", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  renderOnboarding(host, { ...init, presence: { mode: "character", character: "bit" } }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  click(host, ".ob-next");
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
  click(host, ".ob-next");
  click(host, ".ob-next");
  h.setPref({ mode: "character", character: "bit" });
  expect(host.querySelector('.ob-choice[data-choice="bit"]')!.getAttribute("aria-checked")).toBe("true");
  expect(step(host)).toBe("2");
  click(host, ".ob-skip");
  expect(done?.pref).toEqual({ mode: "character", character: "bit" });
});

test("setSettings fills in the Engine's hotkeys and mode, but never overrides the user's pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, init, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  h.setSettings({ usage: "keyboard", hotkeys: { palette: "Alt+K", voice: "Alt+J" } });
  expect(host.querySelector('.ob-mode[data-usage="keyboard"]')!.getAttribute("aria-checked")).toBe("true");
  expect(shortcutRows(host)).toEqual([["Open Engine", "⌥K"]]);
  click(host, '.ob-mode[data-usage="voice"]');
  h.setSettings({ usage: "both", hotkeys: { palette: "Alt+K", voice: "Alt+J" } });
  expect(host.querySelector('.ob-mode[data-usage="voice"]')!.getAttribute("aria-checked")).toBe("true");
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
  host.querySelector<HTMLElement>('.ob-mode[data-usage="both"]')!.focus();
  h.setSettings({ usage: "voice" });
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

test("voice off: the Engine's mode is shown with a note; clicking the selected Both is a pick", () => {
  const host = makeHost();
  let done: OnboardingResult | undefined;
  const h = renderOnboarding(host, { presence: DEFAULT_PRESENCE }, { onDone: (r) => { done = r; } });
  click(host, ".ob-next");
  h.setSettings({ usage: "both", voiceOn: false });
  expect(host.querySelector('.ob-mode[data-usage="both"]')!.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector(".ob-shortcuts .ds-group-foot")?.textContent).toContain("Voice is off");
  click(host, '.ob-mode[data-usage="both"]');
  expect(host.querySelector(".ob-shortcuts .ds-group-foot")).toBeNull();
  click(host, ".ob-skip");
  expect(done).toEqual({ pref: DEFAULT_PRESENCE, usage: "both" });

  // Keyboard needs no voice: no note.
  const kb = makeHost();
  const k = renderOnboarding(kb, { presence: DEFAULT_PRESENCE }, { onDone: () => {} });
  click(kb, ".ob-next");
  k.setSettings({ usage: "keyboard", voiceOn: false });
  expect(kb.querySelector(".ob-shortcuts .ds-group-foot")).toBeNull();
});
