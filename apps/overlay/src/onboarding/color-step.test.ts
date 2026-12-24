import { afterEach, expect, test } from "bun:test";
import { defaultColor, type WindowFill } from "@agentic/contracts";
import { PRESETS } from "../appearance/color.js";
import { DEFAULT_PRESENCE, type PresencePref } from "../presence/prefs.js";
import { renderOnboarding, type OnboardingHandle, type OnboardingResult } from "./onboarding.js";

const opened: { host: HTMLElement; handle: OnboardingHandle }[] = [];
afterEach(() => {
  for (const { host, handle } of opened.splice(0)) {
    handle.destroy();
    host.remove();
  }
});

const COLOR_STEP = 4;
const LAST_STEP = 6;
const GRAPHITE = defaultColor().fills.windows;
const filled = (name: string, rest: Partial<WindowFill> = {}): WindowFill => ({ ...GRAPHITE, dots: [...PRESETS.find((p) => p.name === name)!.dots], ...rest });

function open({ fill, presence = DEFAULT_PRESENCE }: { fill?: WindowFill; presence?: PresencePref } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const painted: (WindowFill | undefined)[] = [];
  let done: OnboardingResult | undefined;
  let renders = 0;
  const handle = renderOnboarding(host, { presence, ...(fill ? { fill } : {}) }, {
    onDone: (result) => { done = result; },
    onFill: (picked) => painted.push(picked),
    onRender: () => { renders += 1; },
  });
  opened.push({ host, handle });
  const click = (selector: string): void => host.querySelector<HTMLElement>(selector)!.click();
  const go = (steps: number): void => { for (let i = 0; i < steps; i += 1) click(".ob-next"); };
  const preset = (name: string): HTMLElement => host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!;
  const slider = (name: string): HTMLInputElement => [...host.querySelectorAll("label")].find((label) => label.textContent === name)!.querySelector("input")!;
  go(COLOR_STEP);
  return {
    host, handle, painted, click, go, preset, slider,
    more: host.querySelector<HTMLElement>(".ob-more")!,
    done: () => done,
    renders: () => renders,
    chosen: () => [...host.querySelectorAll('.wc-presets [aria-pressed="true"]')].map((circle) => circle.getAttribute("aria-label")),
    slide: (name: string, value: number) => {
      slider(name).value = String(value);
      for (const type of ["input", "change"]) slider(name).dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

test("after the look comes the colour, with Graphite chosen; what follows it is memory", () => {
  const o = open();
  expect([o.host.querySelector("h1")!.textContent, o.chosen()]).toEqual(["Pick your colour", ["Graphite"]]);
  expect(o.host.textContent).toContain("All my windows will wear it. Change it any time in Settings.");
  o.go(1);
  expect(o.host.querySelector("h1")!.textContent).toBe("What should Engine remember?");
});

test("a pick is worn at once and handed over at the end, with the stored intensity and grain", () => {
  const o = open({ fill: { ...GRAPHITE, intensity: 0.5, grain: 0.6 } });
  o.preset("Coral").click();
  const reef = filled("Reef", { intensity: 0.5, grain: 0.6 });
  o.preset("Reef").click();
  expect([o.painted.at(-1), o.chosen()]).toEqual([reef, ["Reef"]]);
  expect(o.done()).toBeUndefined();
  o.go(LAST_STEP - COLOR_STEP + 1);
  expect(o.done()?.fill).toEqual(reef);
});

test("Skip keeps a colour that was picked, as it keeps a picked look", () => {
  const o = open();
  o.preset("Reef").click();
  o.click(".ob-skip");
  expect(o.done()?.fill).toEqual(filled("Reef"));
});

test("without a pick neither Skip nor Continue hands over a colour, and nothing is repainted", () => {
  const [skipped, walked] = [open({ fill: filled("Moss") }), open()];
  skipped.more.click();
  skipped.click(".ob-skip");
  walked.go(LAST_STEP - COLOR_STEP + 1);
  for (const o of [skipped, walked]) {
    expect(o.done()).toBeDefined();
    expect([o.done(), o.painted]).toEqual([expect.not.objectContaining({ fill: expect.anything() }), []]);
  }
});

test("the picked colour is still shown after Back and forward", () => {
  const o = open();
  o.preset("Dawn").click();
  o.click(".ob-back");
  o.go(1);
  expect(o.chosen()).toEqual(["Dawn"]);
  o.go(1);
  o.click(".ob-back");
  expect(o.chosen()).toEqual(["Dawn"]);
});

test("the stored colour is the current choice, also when it arrives late, and never replaces a pick", () => {
  const o = open({ fill: filled("Sky") });
  expect(o.chosen()).toEqual(["Sky"]);
  o.handle.setSettings({ fill: filled("Rose") });
  expect([o.chosen(), o.painted]).toEqual([["Rose"], []]);
  o.preset("Moss").click();
  o.handle.setSettings({ fill: filled("Sky") });
  expect([o.chosen(), o.handle.result().fill]).toEqual([["Moss"], filled("Moss")]);
});

test("Mix my own opens the field and the sliders, and the window is asked to fit each time", () => {
  const o = open();
  const mixer = (): boolean => o.host.querySelector(".wc-field")!.closest("[hidden]") === null;
  const look = (): unknown[] => [o.more.textContent, o.more.getAttribute("aria-expanded"), mixer()];
  expect(look()).toEqual(["Mix my own", "false", false]);
  const before = o.renders();
  o.more.click();
  expect([look(), o.renders()]).toEqual([["Fewer options", "true", true], before + 1]);
  o.preset("Coral").click();
  expect(o.renders()).toBe(before + 2);
  o.slide("Intensity", 30);
  o.slide("Grain", 90);
  expect([o.painted.at(-1), o.handle.result().fill]).toEqual([filled("Coral", { intensity: 0.3, grain: 0.9 }), filled("Coral", { intensity: 0.3, grain: 0.9 })]);
  o.more.click();
  expect([look(), o.chosen()]).toEqual([["Mix my own", "false", false], ["Coral"]]);
});

test("a cancelled drag goes back to the colour before it, and to no pick when there was none", () => {
  const o = open();
  o.more.click();
  const field = o.host.querySelector<HTMLElement>(".wc-field")!;
  field.setPointerCapture = () => {};
  field.getBoundingClientRect = () => new window.DOMRect(0, 0, 440, 120) as unknown as DOMRect;
  const cancelledDrag = (): void => {
    for (const [type, x] of [["pointerdown", 400], ["pointercancel", 400]] as const) {
      field.dispatchEvent(new window.PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 60 }) as unknown as Event);
    }
  };
  cancelledDrag();
  expect(o.painted).toStrictEqual([expect.objectContaining({ intensity: 0.8 }), undefined]);
  expect([o.chosen(), o.handle.result().fill]).toStrictEqual([["Graphite"], undefined]);
  o.preset("Sky").click();
  cancelledDrag();
  expect([o.painted.at(-1), o.handle.result().fill]).toEqual([filled("Sky"), filled("Sky")]);
});

test("the orb stands above the colours; a person who chose voice only sees none", () => {
  expect(open().host.querySelectorAll(".presence-lg .presence-orb")).toHaveLength(1);
  expect(open({ presence: { mode: "voice-only", character: "ember" } }).host.querySelector(".presence")).toBeNull();
});
