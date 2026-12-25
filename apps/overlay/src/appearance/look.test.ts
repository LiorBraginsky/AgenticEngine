import { afterEach, expect, test } from "bun:test";
import { defaultColor, type ColorPref, type WindowFill } from "@agentic/contracts";
import { tones } from "./color.js";
import { lookCss, paintWindows } from "./look.js";

const root = document.documentElement;
const shell = (globalThis as unknown as { window: { __TAURI_INTERNALS__?: { invoke(cmd: string, args: unknown): Promise<unknown> } } }).window;
const written = (): string => document.getElementById("window-look")?.textContent ?? "";
const OFF = { kind: "off", depth: 0.5, dot: { h: 0, s: 0 } } as const;
const fill = (h: number, s: number): WindowFill => ({ dots: [{ h, s }], intensity: 0.8, grain: 0.2 });
const PLAIN = fill(255, 0);

function rulesFor(css: string, kind: string): string[] {
  return css.split("\n").filter((line) => line.includes(`[data-window="${kind}"]`));
}

afterEach(() => {
  document.getElementById("window-look")?.remove();
  delete root.dataset["tinted"];
  delete root.dataset["panels"];
  delete root.dataset["window"];
  delete shell.__TAURI_INTERNALS__;
});

test("nobody chose a colour: every window is painted in Graphite, with a glass panel like in any colour", () => {
  paintWindows(defaultColor());
  for (const kind of ["windows", "palette", "pill", "cards"]) expect(rulesFor(written(), kind)[0]).toContain(`--ds-fill: ${tones(PLAIN, OFF, false)["--ds-fill"]};`);
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual(["windows palette pill cards", "windows palette"]);
});

test("one colour for all windows is the windows' own, each in light and dark", () => {
  const css = lookCss({ ...defaultColor(), fills: { windows: fill(35, 0.8), palette: PLAIN, pill: PLAIN, cards: PLAIN } });
  for (const kind of ["windows", "palette", "pill", "cards"]) {
    const [light, darkBySystem, darkByChoice] = rulesFor(css, kind);
    expect(light).toContain(`--ds-fill: ${tones(fill(35, 0.8), OFF, false)["--ds-fill"]};`);
    expect(darkBySystem).toContain(`--ds-fill: ${tones(fill(35, 0.8), OFF, true)["--ds-fill"]};`);
    expect(darkByChoice).toContain(`--ds-fill: ${tones(fill(35, 0.8), OFF, true)["--ds-fill"]};`);
  }
});

test("a colour per window kind reaches only that kind, and choosing none again brings Graphite back", () => {
  const chosen: ColorPref = { ...defaultColor(), same: false, fills: { windows: PLAIN, palette: fill(240, 0.75), pill: PLAIN, cards: fill(80, 0.85) } };
  paintWindows(chosen);
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual(["windows palette pill cards", "windows palette"]);
  for (const kind of ["windows", "pill"]) expect(rulesFor(written(), kind)[0]).toContain(`--ds-fill: ${tones(PLAIN, OFF, false)["--ds-fill"]};`);
  expect(rulesFor(written(), "palette")[0]).toContain(tones(fill(240, 0.75), OFF, false)["--ds-fill"]!);
  expect(rulesFor(written(), "cards")[0]).toContain(tones(fill(80, 0.85), OFF, false)["--ds-fill"]!);
  paintWindows(defaultColor());
  expect(written()).toBe(lookCss(defaultColor()));
});

test("a panel picked for Graphite changes the panel and leaves the window's fill as it is", () => {
  const picked: ColorPref = { ...defaultColor(), panel: { kind: "solid", depth: 0.5, dot: { h: 120, s: 0.8 } } };
  paintWindows(picked);
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual(["windows palette pill cards", "windows palette"]);
  const [light] = rulesFor(written(), "palette");
  expect(light).toContain("--ds-sheet: oklch(");
  expect(light).toContain(`--ds-fill: ${tones(PLAIN, OFF, false)["--ds-fill"]};`);
});

function shellCalls(): unknown[][] {
  const calls: unknown[][] = [];
  shell.__TAURI_INTERNALS__ = { invoke: async (...call) => { calls.push(call); } };
  return calls;
}
const all = (one: WindowFill): ColorPref => ({ ...defaultColor(), fills: { windows: one, palette: one, pill: one, cards: one } });

test("Settings and Memory go under their title bar once, in Graphite too, and stay there in every colour", () => {
  const calls = shellCalls();
  root.dataset["window"] = "windows";
  for (const color of [defaultColor(), all(fill(35, 0.8)), all(fill(240, 0.7)), defaultColor()]) paintWindows(color);
  expect(calls.map(([cmd, args]) => [cmd, args])).toEqual([["set_page_under_title_bar", { under: true }]]);
});

test("a page without a title bar leaves the title bar alone", () => {
  const calls = shellCalls();
  paintWindows(all(fill(35, 0.8)));
  paintWindows(defaultColor());
  expect(calls).toEqual([]);
});
