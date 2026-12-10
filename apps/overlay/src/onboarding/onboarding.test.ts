import { test, expect } from "bun:test";
import { renderOnboarding, ONBOARDING_STEPS } from "./onboarding.js";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}
const click = (host: HTMLElement, sel: string): void => host.querySelector<HTMLElement>(sel)!.click();

test("walks through all steps and finishes with the picked presence", () => {
  const host = makeHost();
  let done: PresencePref | undefined;
  const previews: PresencePref[] = [];
  renderOnboarding(host, DEFAULT_PRESENCE, { onDone: (p) => { done = p; }, onPrefChange: (p) => previews.push(p) });

  expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("0");
  expect(host.querySelector(".ob-back")).toBeNull();
  click(host, ".ob-next");
  expect(host.querySelectorAll(".ob-choice").length).toBe(4);

  click(host, '.ob-choice[data-choice="bit"]');
  expect(previews).toEqual([{ mode: "character", character: "bit" }]);
  expect(host.querySelector('.ob-choice[data-choice="bit"]')!.getAttribute("aria-checked")).toBe("true");
  // Hero preview follows the pick.
  expect(host.querySelector(".onboarding-hero svg.char-bit")).not.toBeNull();

  click(host, ".ob-next");
  expect(host.querySelector(".ob-next")!.textContent).toBe("Start");
  expect(host.querySelectorAll(".dot").length).toBe(ONBOARDING_STEPS);
  click(host, ".ob-next");
  expect(done).toEqual({ mode: "character", character: "bit" });
});

test("voice-only keeps the earlier character choice for later", () => {
  const host = makeHost();
  let done: PresencePref | undefined;
  renderOnboarding(host, { mode: "character", character: "bit" }, { onDone: (p) => { done = p; } });
  click(host, ".ob-next");
  click(host, '.ob-choice[data-choice="voice-only"]');
  click(host, ".ob-skip");
  expect(done).toEqual({ mode: "voice-only", character: "bit" });
});

test("back returns to the previous step", () => {
  const host = makeHost();
  renderOnboarding(host, DEFAULT_PRESENCE, { onDone: () => {} });
  click(host, ".ob-next");
  click(host, ".ob-back");
  expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("0");
});

test("onRender fires after every step change so the window can be resized", () => {
  const host = makeHost();
  let renders = 0;
  renderOnboarding(host, DEFAULT_PRESENCE, { onDone: () => {}, onRender: () => { renders += 1; } });
  expect(renders).toBe(1);
  click(host, ".ob-next");
  click(host, '.ob-choice[data-choice="ember"]');
  click(host, ".ob-back");
  expect(renders).toBe(4);
});

test("setPref from outside updates the shown pick and what Start saves", () => {
  const host = makeHost();
  let done: PresencePref | undefined;
  const h = renderOnboarding(host, DEFAULT_PRESENCE, { onDone: (p) => { done = p; } });
  click(host, ".ob-next");
  h.setPref({ mode: "character", character: "bit" });
  expect(host.querySelector('.ob-choice[data-choice="bit"]')!.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector(".onboarding-card")!.getAttribute("data-step")).toBe("1");
  click(host, ".ob-skip");
  expect(done).toEqual({ mode: "character", character: "bit" });
});

test("last step offers 'how I think' only when wired, and it hands over the pick", () => {
  const plain = makeHost();
  renderOnboarding(plain, DEFAULT_PRESENCE, { onDone: () => {} });
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(plain, ".ob-next");
  expect(plain.querySelector(".ob-setup")).toBeNull();

  const host = makeHost();
  let setup: PresencePref | undefined;
  let done = false;
  renderOnboarding(host, DEFAULT_PRESENCE, { onDone: () => { done = true; }, onSetupThinking: (p) => { setup = p; } });
  expect(host.querySelector(".ob-setup")).toBeNull(); // not on the first step
  for (let i = 1; i < ONBOARDING_STEPS; i++) click(host, ".ob-next");
  click(host, ".ob-setup");
  expect(setup).toEqual(DEFAULT_PRESENCE);
  expect(done).toBe(false);
});
