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

test("nobody chose a colour: no rule is written and no window is marked", () => {
  expect(lookCss(defaultColor())).toBe("");
  paintWindows(defaultColor());
  expect(written()).toBe("");
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual([undefined, undefined]);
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

test("a colour per window kind reaches only that kind, and choosing none again clears it", () => {
  const chosen: ColorPref = { ...defaultColor(), same: false, fills: { windows: PLAIN, palette: fill(240, 0.75), pill: PLAIN, cards: fill(80, 0.85) } };
  paintWindows(chosen);
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual(["palette cards", "palette"]);
  expect(rulesFor(written(), "windows").concat(rulesFor(written(), "pill"))).toEqual([]);
  expect(rulesFor(written(), "palette")[0]).toContain(tones(fill(240, 0.75), OFF, false)["--ds-fill"]!);
  expect(rulesFor(written(), "cards")[0]).toContain(tones(fill(80, 0.85), OFF, false)["--ds-fill"]!);
  paintWindows(defaultColor());
  expect(written()).toBe("");
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual([undefined, undefined]);
});

test("a panel picked on a plain window adds the panel and leaves the window as it is", () => {
  const picked: ColorPref = { ...defaultColor(), panel: { kind: "solid", depth: 0.5, dot: { h: 120, s: 0.8 } } };
  paintWindows(picked);
  expect([root.dataset["tinted"], root.dataset["panels"]]).toStrictEqual([undefined, "windows palette"]);
  const [light] = rulesFor(written(), "palette");
  expect(light).toContain("--ds-sheet: oklch(");
  expect(light).not.toContain("--ds-fill");
  expect(light).not.toContain("--ds-accent");
});

function shellCalls(): unknown[][] {
  const calls: unknown[][] = [];
  shell.__TAURI_INTERNALS__ = { invoke: async (...call) => { calls.push(call); } };
  return calls;
}
const all = (one: WindowFill): ColorPref => ({ ...defaultColor(), fills: { windows: one, palette: one, pill: one, cards: one } });

test("Settings and Memory go under their title bar once when a colour comes, and back once when it goes", () => {
  const calls = shellCalls();
  root.dataset["window"] = "windows";
  paintWindows(defaultColor());
  paintWindows({ ...defaultColor(), panel: { kind: "glass", depth: 0.5, dot: { h: 0, s: 0 } } });
  expect(calls).toEqual([]);
  for (const color of [all(fill(35, 0.8)), all(fill(240, 0.7)), all(fill(240, 0.7)), defaultColor(), defaultColor()]) paintWindows(color);
  expect(calls.map(([cmd, args]) => [cmd, args])).toEqual([["set_page_under_title_bar", { under: true }], ["set_page_under_title_bar", { under: false }]]);
});

test("a page without a title bar, and a colour for other windows only, leave the title bar alone", () => {
  const calls = shellCalls();
  paintWindows(all(fill(35, 0.8)));
  paintWindows(defaultColor());
  root.dataset["window"] = "windows";
  paintWindows({ ...all(fill(35, 0.8)), same: false, fills: { ...all(fill(35, 0.8)).fills, windows: PLAIN } });
  expect(root.dataset["tinted"]).toBe("palette pill cards");
  expect(calls).toEqual([]);
});
