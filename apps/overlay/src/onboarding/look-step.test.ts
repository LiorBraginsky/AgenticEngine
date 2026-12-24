import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";
import { renderLookStep, SCENE_MS } from "./look-step.js";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

function open(pref: PresencePref = DEFAULT_PRESENCE): { body: HTMLElement; picks: PresencePref[]; destroy(): void } {
  const body = document.createElement("div");
  document.body.appendChild(body);
  const picks: PresencePref[] = [];
  const step = renderLookStep(body, pref, (p) => picks.push(p));
  return { body, picks, destroy: () => { step.destroy(); body.remove(); } };
}
const orbState = (body: HTMLElement): string | undefined => body.querySelector<HTMLElement>(".presence")!.dataset["state"];
const choice = (body: HTMLElement, mode: string): HTMLElement => body.querySelector<HTMLElement>(`.ob-choice[data-choice="${mode}"]`)!;

test("the look step shows the large orb, the only sizes that draw the new one", () => {
  const s = open();
  expect(s.body.querySelector(".presence-xl .presence-orb")).not.toBeNull();
  expect(s.body.querySelector(".presence-sm")).toBeNull();
  s.destroy();
});

test("the orb goes idle, listening, working and round again, and stops when the step closes", () => {
  const s = open();
  const seen = [orbState(s.body)];
  for (let i = 0; i < 3; i++) {
    jest.advanceTimersByTime(SCENE_MS);
    seen.push(orbState(s.body));
  }
  expect(seen).toEqual(["idle", "listening", "working", "idle"]);
  s.destroy();
  jest.advanceTimersByTime(SCENE_MS);
  expect(orbState(s.body)).toBe("idle");
});

test("a pick swaps the stage in place: same orb, new caption, focus on the picked look", () => {
  const s = open({ mode: "orb", character: "bit" });
  const orb = s.body.querySelector(".presence");
  const stage = s.body.querySelector<HTMLElement>(".ob-look-stage")!;
  expect(stage.dataset["look"]).toBe("orb");
  choice(s.body, "voice-only").click();
  expect(stage.dataset["look"]).toBe("voice-only");
  expect(s.body.querySelector(".presence")).toBe(orb);
  expect(s.body.textContent).toContain("A small panel with your words and my answers.");
  expect(document.activeElement).toBe(choice(s.body, "voice-only"));
  expect(s.picks).toEqual([{ mode: "voice-only", character: "bit" }]);
  s.destroy();
});

test("arrow keys move between the looks both ways", () => {
  const s = open();
  const press = (mode: string, key: string): void => {
    choice(s.body, mode).dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  press("orb", "ArrowRight");
  expect(choice(s.body, "voice-only").getAttribute("aria-checked")).toBe("true");
  expect(choice(s.body, "voice-only").tabIndex).toBe(0);
  expect(choice(s.body, "orb").tabIndex).toBe(-1);
  press("voice-only", "ArrowLeft");
  expect(choice(s.body, "orb").getAttribute("aria-checked")).toBe("true");
  expect(s.picks.map((p) => p.mode)).toEqual(["voice-only", "orb"]);
  s.destroy();
});
