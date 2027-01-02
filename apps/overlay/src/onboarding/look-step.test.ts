import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";
import type { AvatarOptions, MountAvatar } from "../presence/avatar/index.js";
import { renderOnboarding, type OnboardingHandle } from "./onboarding.js";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

interface Opened { host: HTMLElement; picks: PresencePref[]; handle: OnboardingHandle; before: number }
function open(presence: PresencePref = DEFAULT_PRESENCE): Opened {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const picks: PresencePref[] = [];
  const handle = renderOnboarding(host, { presence }, { onDone: () => {}, onPrefChange: (p) => picks.push(p) });
  next(host);
  const before = jest.getTimerCount();
  next(host);
  return { host, picks, handle, before };
}
const next = (host: HTMLElement): void => host.querySelector<HTMLElement>(".ob-next")!.click();
const orbState = (host: HTMLElement): string | undefined => host.querySelector<HTMLElement>(".presence")!.dataset["state"];
const choice = (host: HTMLElement, mode: string): HTMLElement => host.querySelector<HTMLElement>(`.ob-choice[data-choice="${mode}"]`)!;

test("the look step shows the orb at the size that draws the current one", () => {
  const { host, handle } = open();
  expect(host.querySelector(".presence-xl .presence-orb")).not.toBeNull();
  expect(host.querySelector(".presence-sm")).toBeNull();
  handle.destroy();
});

test("every onboarding orb changes state gently, and the voice fades in and back to silence", () => {
  const made: { opts: AvatarOptions; levels: number[] }[] = [];
  const mountAvatar: MountAvatar = (_canvas, opts = {}) => {
    const levels: number[] = [];
    made.push({ opts, levels });
    return {
      setState: () => {}, setMood: () => {}, setTheme: () => {}, setReducedMotion: () => {}, wake: () => {}, pose: () => ({ at: 0, values: [] }), paint: () => {}, destroy: () => {},
      setLevel: (level) => { levels.push(level); },
    };
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const handle = renderOnboarding(host, { presence: DEFAULT_PRESENCE, presenceDeps: { mountAvatar } }, { onDone: () => {} });
  for (let i = 0; i < 2; i++) next(host);
  expect(made.map(({ opts }) => opts.gentle)).toEqual([true, true, true]);
  const { levels } = made[2]!;
  jest.advanceTimersByTime(2_000);
  expect(Math.max(...levels)).toBe(0);
  jest.advanceTimersByTime(60);
  expect(Math.max(...levels)).toBeLessThan(0.15);
  jest.advanceTimersByTime(1_940);
  expect(Math.max(...levels)).toBeGreaterThan(0.2);
  jest.advanceTimersByTime(4_000);
  expect(levels.at(-1)).toBe(0);
  handle.destroy();
});

test("the orb goes idle, listening, working and round again", () => {
  const { host, handle } = open();
  const seen = [orbState(host)];
  for (let i = 0; i < 3; i++) {
    const ms = orbState(host) === "working" ? 4_000 : 2_000;
    jest.advanceTimersByTime(ms - 1);
    expect(orbState(host)).toBe(seen.at(-1));
    jest.advanceTimersByTime(1);
    seen.push(orbState(host));
  }
  expect(seen).toEqual(["idle", "listening", "working", "idle"]);
  handle.destroy();
});

const leaving: readonly [string, (o: Opened) => void][] = [
  ["Continue", ({ host }) => next(host)],
  ["Back", ({ host }) => host.querySelector<HTMLElement>(".ob-back")!.click()],
  ["closing onboarding", ({ handle }) => handle.destroy()],
];
for (const [name, leave] of leaving) {
  test(`${name} stops the look step: its words stay put and no timer is left`, () => {
    const o = open();
    expect(jest.getTimerCount()).toBeGreaterThan(o.before);
    const stage = o.host.querySelector<HTMLElement>(".ob-look-stage")!;
    leave(o);
    expect(jest.getTimerCount()).toBeLessThanOrEqual(o.before);
    jest.advanceTimersByTime(2_000);
    expect(stage.dataset["state"]).toBe("idle");
    o.handle.destroy();
  });
}

test("a look change from outside while the step is open does not double its timers", () => {
  const { host, handle } = open();
  const running = jest.getTimerCount();
  handle.setPref({ mode: "voice-only", character: "ember" });
  expect(jest.getTimerCount()).toBe(running);
  expect(host.querySelector<HTMLElement>(".ob-look-stage")!.dataset["look"]).toBe("voice-only");
  handle.destroy();
});

test("a pick swaps the stage in place: same orb, new caption, focus on the picked look", () => {
  const { host, picks, handle } = open({ mode: "orb", character: "bit" });
  const orb = host.querySelector(".presence");
  const stage = host.querySelector<HTMLElement>(".ob-look-stage")!;
  expect(stage.dataset["look"]).toBe("orb");
  choice(host, "voice-only").click();
  expect(stage.dataset["look"]).toBe("voice-only");
  expect(host.querySelector(".presence")).toBe(orb);
  expect(host.textContent).toContain("A small panel with your words and my answers.");
  expect(document.activeElement).toBe(choice(host, "voice-only"));
  expect(picks).toEqual([{ mode: "voice-only", character: "bit" }]);
  handle.destroy();
});

test("arrow keys move between the looks both ways", () => {
  const { host, picks, handle } = open();
  const press = (mode: string, key: string): void => {
    choice(host, mode).dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  press("orb", "ArrowLeft");
  expect(choice(host, "voice-only").getAttribute("aria-checked")).toBe("true");
  expect([choice(host, "orb").tabIndex, choice(host, "voice-only").tabIndex]).toEqual([-1, 0]);
  press("voice-only", "ArrowRight");
  expect(choice(host, "orb").getAttribute("aria-checked")).toBe("true");
  press("orb", "ArrowRight");
  expect(host.textContent).toContain("A small forest light that keeps you company.");
  expect(picks.map((p) => [p.mode, p.character].join())).toEqual(["voice-only,ember", "orb,ember", "orb,spirit"]);
  handle.destroy();
});
