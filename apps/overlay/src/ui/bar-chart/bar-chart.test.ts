import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { axisStep, barChart, SHADES, seriesKey, SERIES_TONES, type BarChartOptions } from "./bar-chart.js";

const CHART: BarChartOptions = {
  label: "By day",
  series: [{ name: "Tasks", tone: "1" }, { name: "Talk", tone: "2" }],
  columns: [
    { title: "Monday", tick: "1", values: [3, 1], total: "4" },
    { title: "Tuesday", tick: "2", values: [0, 2], total: "2", note: "plus 1 unknown" },
    { title: "Wednesday", tick: "3", values: [0, 0], total: "Nothing" },
  ],
  leastStep: 1,
  format: String,
  formatTick: String,
};

let shown: HTMLElement | null = null;
afterEach(() => {
  shown?.remove();
  shown = null;
});

function draw(options: Partial<BarChartOptions> = {}) {
  shown = barChart({ ...CHART, ...options });
  document.body.append(shown);
  const chart = shown;
  const bars = [...chart.querySelectorAll<HTMLElement>(".ds-bars-col")];
  const tip = chart.querySelector<HTMLElement>(".ds-bars-tip")!;
  const said = (): string[] | null => (tip.hidden ? null : [...tip.children].map((n) => [...n.children].map((c) => c.textContent).filter((t) => t !== "").join(" ") || (n.textContent ?? "")));
  const press = (key: string): void => { document.activeElement!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }) as unknown as Event, { key })); };
  return { chart, bars, said, press };
}

test("the axis takes round steps, four at most, and never one that is too small to print", () => {
  expect([0, 0.003, 0.04, 0.19, 0.2, 0.21, 3, 7, 41, 900].map((top) => Number(axisStep(top, 0.01).toFixed(6)))).toStrictEqual([0.01, 0.01, 0.01, 0.05, 0.05, 0.1, 1, 2, 20, 500]);
});

test("bars stand to scale, and the pieces of a bar divide it as the numbers do", () => {
  const { chart, bars } = draw();
  expect([...chart.querySelectorAll(".ds-bars-grid span")].map((n) => n.textContent)).toStrictEqual(["0", "1", "2", "3", "4"]);
  const stacks = bars.map((b) => b.querySelector<HTMLElement>(".ds-bars-stack")!);
  expect(stacks.map((s) => s.style.height)).toStrictEqual(["100%", "50%", "0%"]);
  expect(stacks.map((s) => [...s.children].map((p) => [(p as HTMLElement).dataset["tone"], (p as HTMLElement).style.flexGrow]))).toStrictEqual([[["2", "25"], ["1", "75"]], [["2", "100"]], []]);
});

test("every bar tells its sums in words, so colour is never the only sign", () => {
  const { chart, bars } = draw();
  expect(chart.getAttribute("aria-label")).toBe("By day");
  expect(bars.map((b) => b.getAttribute("aria-label"))).toStrictEqual(["Monday: 4. Tasks 3, Talk 1", "Tuesday: 2. Talk 2. plus 1 unknown", "Wednesday: Nothing"]);
});

test("the day's sums show under the pointer and with the keyboard, and Escape hides them", () => {
  const { chart, bars, said, press } = draw();
  const point = (type: string, at: Element): void => { at.dispatchEvent(new window.Event(type, { bubbles: type === "pointerover" }) as unknown as Event); };
  const area = chart.querySelector(".ds-bars-cols")!;
  expect(said()).toBeNull();
  point("pointerover", bars[1]!.firstElementChild!);
  expect(said()).toStrictEqual(["Tuesday 2", "Talk 2", "plus 1 unknown"]);
  point("pointerleave", area);
  expect(said()).toBeNull();

  expect(bars.map((b) => b.tabIndex)).toStrictEqual([-1, 0, -1]);
  bars[1]!.focus();
  press("ArrowLeft");
  press("ArrowLeft");
  expect([document.activeElement === bars[0], said()]).toStrictEqual([true, ["Monday 4", "Tasks 3", "Talk 1"]]);
  point("pointerover", bars[2]!);
  point("pointerleave", area);
  expect(said()?.[0]).toBe("Monday 4");
  press("Escape");
  expect(said()).toBeNull();
  press("End");
  expect([document.activeElement === bars[2], bars.map((b) => b.tabIndex), said()]).toStrictEqual([true, [-1, -1, 0], ["Wednesday Nothing"]]);
  bars[2]!.blur();
  expect(said()).toBeNull();
});

test("many bars name every fifth, few bars name each", () => {
  const columns = Array.from({ length: 31 }, (_, i) => ({ title: `Day ${i + 1}`, tick: String(i + 1), values: [1, 1], total: "2" }));
  const ticks = ({ chart }: ReturnType<typeof draw>): string[] => [...chart.querySelectorAll("em")].map((n) => n.textContent);
  expect(ticks(draw({ columns }))).toStrictEqual(["1", "5", "10", "15", "20", "25", "30"]);
  expect(ticks(draw())).toStrictEqual(["1", "2", "3"]);
});

test("a name is text, never markup", () => {
  const { chart, bars } = draw({ series: [{ name: "<b id=x>", tone: "1" }] });
  bars[0]!.focus();
  expect([chart.querySelector("#x"), chart.querySelector(".ds-bars-tip")?.textContent]).toStrictEqual([null, "Monday4<b id=x>3"]);
});

describe("the colours", () => {
  const tokens = readFileSync(join(import.meta.dir, "../tokens.css"), "utf8");
  const block = (selector: string): string => {
    const from = tokens.indexOf(`${selector} {`);
    return tokens.slice(from, tokens.indexOf("}", from));
  };
  const hexOf = (css: string, name: string): string => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`).exec(css)?.[1] ?? "missing";
  const light = (hex: string): number => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [low = 0, high = 0] = [light(a), light(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };

  test("each stands out from the panel, 3 to 1 or more, in light and in dark, and no two are the same", () => {
    for (const css of [block(':root, :root[data-theme="light"]'), block(':root:not([data-theme="light"])')]) {
      const colours = SERIES_TONES.map((tone) => hexOf(css, `--ds-series-${tone}`));
      expect(new Set(colours).size).toBe(SERIES_TONES.length);
      for (const panel of ["--ds-win", "--ds-group"]) for (const colour of colours) expect({ colour, panel, ok: contrast(colour, hexOf(css, panel)) >= 3 }).toEqual({ colour, panel, ok: true });
    }
  });

  test("a legend mark takes the colour of its bar", () => {
    const css = readFileSync(join(import.meta.dir, "bar-chart.css"), "utf8");
    for (const tone of SERIES_TONES) {
      expect(seriesKey({ tone }).dataset["tone"]).toBe(tone);
      expect(css).toContain(`:is(.ds-series-key, .ds-bars-stack b)[data-tone="${tone}"] { --_tone: var(--ds-series-${tone}); }`);
    }
    expect(css).toContain("background: color-mix(in oklab, var(--_tone) var(--_shade, 100%), var(--ds-win))");
  });

  test("a shade is lighter and keeps an edge in the full colour, so it stands out from the panel too; no more than there are", () => {
    const css = readFileSync(join(import.meta.dir, "bar-chart.css"), "utf8");
    expect(css).toContain(":is(.ds-series-key, .ds-bars-stack b)[data-shade] { box-shadow: inset 0 0 0 1px var(--_tone); }");
    const shades = Array.from({ length: SHADES - 1 }, (_, i) => Number(new RegExp(`\\[data-shade="${i + 1}"\\] \\{ --_shade: (\\d+)%; \\}`).exec(css)?.[1]));
    expect(shades).toEqual(shades.toSorted((a, b) => b - a));
    expect(shades.every((n) => n > 0 && n < 100)).toBe(true);
    expect([seriesKey({ tone: "1" }).dataset["shade"], seriesKey({ tone: "1", shade: 99 }).dataset["shade"], seriesKey(null).dataset["tone"]]).toStrictEqual([undefined, String(SHADES - 1), undefined]);
  });
});
