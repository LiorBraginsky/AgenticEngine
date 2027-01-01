import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultColor, WINDOW_KINDS, type ColorDot, type ColorPref, type PanelKind, type WindowFill } from "@agentic/contracts";
import { angleOf, dotAt, hueOf, panelKind, posOf, PRESETS, tones, type Panel, type Tones } from "./color.js";
import { lowestContrast, mixed, sheer } from "./contrast.test-util.js";

const READABLE = 4.5;
const TOKENS_CSS = readFileSync(join(import.meta.dir, "../ui/tokens.css"), "utf8");
function today(theme: "light" | "dark"): Record<string, string> {
  const block = new RegExp(`data-theme="${theme}"\\] \\{([^}]*--ds-win[^}]*)\\}`).exec(TOKENS_CSS)![1]!;
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!]));
}
const TODAY = { light: today("light"), dark: today("dark") };

const BUTTON_CSS = readFileSync(join(import.meta.dir, "../ui/button/button.css"), "utf8");
const share = (rule: RegExp): number => Number(rule.exec(BUTTON_CSS)![1]);
const HOVER = {
  plain: share(/--ds-btn-wash: color-mix\(in oklab, var\(--ds-text\) (\d+)%/),
  toned: share(/--ds-btn-wash: color-mix\(in oklab, var\(--ds-btn-tone\) (\d+)%/),
  words: share(/ color: color-mix\(in oklab, var\(--ds-btn-tone\) (\d+)%, var\(--ds-text\)\)/),
  main: share(/--ds-btn-wash: color-mix\(in oklab, var\(--ds-accent\) (\d+)%/),
};

const HUES = Array.from({ length: 24 }, (_, n) => n * 15);
const spread = (h: number, ...by: number[]): ColorDot[] => [0, ...by].map((step) => ({ h: (h + step) % 360, s: 1 }));
const MIXES: { name: string; dots: readonly ColorDot[] }[] = [
  ...PRESETS,
  ...HUES.flatMap((h) => [spread(h), spread(h, 75), spread(h, 180), spread(h, 75, 150), spread(h, 120, 240)].map((dots) => ({ name: dots.map((d) => d.h).join("+"), dots }))),
];
const PANELS: Panel[] = [
  { kind: "off", depth: 0.5, dot: { h: 0, s: 0 } },
  ...[0, 0.5, 1].map((depth): Panel => ({ kind: "glass", depth, dot: { h: 0, s: 0 } })),
  { kind: "solid", depth: 0.5, dot: { h: 0, s: 0 } },
  ...HUES.map((h): Panel => ({ kind: "solid", depth: 0.5, dot: { h, s: 1 } })),
];

function unreadable(dots: readonly ColorDot[], intensity: number, panel: Panel, dark: boolean): string[] {
  const painted = tones({ dots: [...dots], intensity, grain: 0 }, panel, dark);
  const token = (name: keyof Tones): string => painted[name] ?? TODAY[dark ? "dark" : "light"][name]!;
  const fill = [painted["--ds-fill"] ?? token("--ds-win")];
  const inner = panel.kind === "off" ? fill : [...fill, token("--ds-sheet")];
  const choice = [...inner, token("--ds-group"), painted["--ds-seg"] ?? token("--ds-sel")];
  const surfaces = {
    "the fill": fill,
    "a selected row on the fill": [...fill, token("--ds-sel")],
    "the panel": inner,
    "a group": [...inner, token("--ds-group")],
    "a choice between a few words": choice,
    "the chosen word": [...choice, token("--ds-ctl")],
    "a selected row": [...inner, token("--ds-sel")],
    "the selected palette row": [...inner, painted["--ds-tile"] ?? token("--ds-sel")],
  };
  const pairs = Object.entries(surfaces).flatMap(([name, layers]) => [
    { name: `text on ${name}`, text: token("--ds-text"), layers },
    { name: `second text on ${name}`, text: token("--ds-text-2"), layers },
  ]);
  const [go, stop] = dark ? [painted["--ds-ok"]!, painted["--ds-bad"]!] : [TODAY.light["--ds-go"]!, TODAY.light["--ds-stop"]!];
  for (const [name, layers] of Object.entries({ "the fill": fill, "the panel": inner, "a group": [...inner, token("--ds-group")] })) {
    pairs.push({ name: `green words on ${name}`, text: go, layers }, { name: `red words on ${name}`, text: stop, layers });
    pairs.push({ name: `a button under the pointer on ${name}`, text: token("--ds-text"), layers: [...layers, sheer(token("--ds-text"), HOVER.plain)] });
    for (const [tone, css] of Object.entries({ green: go, red: stop })) {
      pairs.push({ name: `a ${tone} button under the pointer on ${name}`, text: mixed(css, token("--ds-text"), HOVER.words), layers: [...layers, sheer(css, HOVER.toned)] });
    }
  }
  if (painted["--ds-bad"] !== undefined) {
    pairs.push({ name: "text on a red button", text: painted["--ds-bad-fg"]!, layers: [painted["--ds-bad"]] });
  }
  const accent = token("--ds-accent");
  pairs.push({ name: "the main button under the pointer", text: token("--ds-accent-fg"), layers: [mixed(accent, token("--ds-text"), HOVER.main)] });
  if (painted["--ds-accent"] !== undefined) pairs.push({ name: "text on the accent", text: token("--ds-accent-fg"), layers: [painted["--ds-accent"]] });
  return pairs.map(({ name, text, layers }) => ({ name, ratio: lowestContrast(text, layers) }))
    .filter(({ ratio }) => ratio < READABLE)
    .map(({ name, ratio }) => `${name} ${ratio.toFixed(3)}`);
}

describe("text stays readable on every colour", () => {
  for (const dark of [false, true]) for (const intensity of [0, 0.8, 1]) {
    test(`${dark ? "dark" : "light"}, intensity ${intensity}`, () => {
      const failures = PANELS.flatMap((panel) => MIXES.flatMap(({ name, dots }) =>
        unreadable(dots, intensity, panel, dark).map((what) => `${name}, ${panel.kind} ${panel.depth} ${panel.dot.h}: ${what}`)));
      expect(failures).toEqual([]);
    });
  }
});

test("Graphite is a quiet grey at the strength a new install has, and a dot leaving grey changes the fill without a jump", () => {
  const graphite = defaultColor().fills.windows;
  const fillOf = (s: number, dark: boolean): string => tones({ ...graphite, dots: [{ h: 255, s }] }, PANELS[0]!, dark)["--ds-fill"]!;
  const lightness = (s: number, dark: boolean): number => Number(/oklch\((\S+)/.exec(fillOf(s, dark))![1]);
  expect([fillOf(0, false), fillOf(0, true)]).toEqual(["oklch(0.940 0.000 255.0)", "oklch(0.295 0.000 255.0)"]);
  for (const dark of [false, true]) for (let s = 0; s < 1; s += 0.02) expect(Math.abs(lightness(s + 0.02, dark) - lightness(s, dark))).toBeLessThan(0.01);
});

test("only a dark window has its own red", () => {
  const panel = PANELS[0]!;
  const red = (s: number, dark: boolean): string | undefined => tones({ dots: [{ h: 150, s }], intensity: 0.8, grain: 0 }, panel, dark)["--ds-bad"];
  expect([red(0.7, true), red(0, true)]).toEqual([expect.any(String), expect.any(String)]);
  expect([red(0.7, false), red(0, false)]).toStrictEqual([undefined, undefined]);
});

test("the corners of the colour field are orange, yellow, green and blue, and a dot returns to where it was", () => {
  const corner = (x: number, y: number): number => Math.round(dotAt(x, y).h);
  expect([corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)]).toEqual([25, 95, 150, 255]);
  for (const h of HUES) {
    expect(hueOf(angleOf(h))).toBeCloseTo(h, 6);
    const { x, y } = posOf({ h, s: 0.6 });
    expect(dotAt(x, y).h).toBeCloseTo(h, 6);
    expect(dotAt(x, y).s).toBeCloseTo(0.6, 6);
  }
});

describe("the inner panel", () => {
  const color = (dots: ColorDot[], kind: PanelKind | null): ColorPref => {
    const fill: WindowFill = { dots, intensity: 0.8, grain: 0 };
    return { ...defaultColor(), fills: { windows: fill, palette: fill, pill: fill, cards: fill }, panel: { kind, depth: 0.5, dot: { h: 0, s: 0 } } };
  };
  const kinds = (pref: ColorPref): PanelKind[] => WINDOW_KINDS.map((kind) => panelKind(pref, kind));

  test("nobody chose one: it is glass, in Graphite as in a colour", () => {
    expect(kinds(color([{ h: 80, s: 0 }], null))).toEqual(["glass", "glass", "off", "off"]);
    expect(kinds(color([{ h: 80, s: 0.8 }], null))).toEqual(["glass", "glass", "off", "off"]);
  });

  test("a chosen one holds for every fill, and the pill and the cards never have one", () => {
    expect(kinds(color([{ h: 80, s: 0 }], "solid"))).toEqual(["solid", "solid", "off", "off"]);
    expect(kinds(color([{ h: 80, s: 0.8 }], "off"))).toEqual(["off", "off", "off", "off"]);
  });
});
