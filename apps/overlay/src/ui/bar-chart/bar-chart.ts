import { el } from "../dom/dom.js";

export const SERIES_TONES = ["1", "2", "3", "4", "5", "other"] as const;
export type SeriesTone = (typeof SERIES_TONES)[number];

export const SHADES = 5;

export interface BarSeries {
  name: string;
  tone: SeriesTone;
  shade?: number;
}

export interface BarColumn {
  title: string;
  tick: string;
  values: readonly number[];
  total: string;
  note?: string;
}

export interface BarChartOptions {
  label: string;
  series: readonly BarSeries[];
  columns: readonly BarColumn[];
  leastStep: number;
  format(value: number): string;
  formatTick(value: number, step: number): string;
}

const MOST_STEPS = 4;
const MOST_TICKS = 12;
const TICK_EVERY = 5;
const TIP_GAP = 8;
const WHOLE = 100;
const ROUNDING = 1e-9;

export function axisStep(top: number, least: number): number {
  for (let ten = 10 ** Math.floor(Math.log10(least)); ; ten *= 10) {
    const step = [1, 2, 5].map((n) => n * ten).find((s) => s >= least - ROUNDING && top / s <= MOST_STEPS + ROUNDING);
    if (step !== undefined) return step;
  }
}

function paint(piece: HTMLElement, { tone, shade = 0 }: Pick<BarSeries, "tone" | "shade">): HTMLElement {
  piece.dataset["tone"] = tone;
  if (shade > 0) piece.dataset["shade"] = String(Math.min(shade, SHADES - 1));
  return piece;
}

export const seriesKey = (of: Pick<BarSeries, "tone" | "shade"> | null): HTMLElement => (of === null ? el("i", "ds-series-key") : paint(el("i", "ds-series-key"), of));

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

export function barChart({ label, series, columns, leastStep, format, formatTick }: BarChartOptions): HTMLElement {
  const top = Math.max(0, ...columns.map((c) => sum(c.values)));
  const step = axisStep(top, leastStep);
  const steps = Math.max(1, Math.ceil(top / step - ROUNDING));
  const most = steps * step;
  const stacked = series.map((s, i) => ({ ...s, i })).sort((a, b) => SERIES_TONES.indexOf(b.tone) - SERIES_TONES.indexOf(a.tone) || (b.shade ?? 0) - (a.shade ?? 0));

  const grid = el("div", "ds-bars-grid", Array.from({ length: steps + 1 }, (_, i) => {
    const line = el("i", undefined, [el("span", undefined, [formatTick(i * step, step)])]);
    line.style.bottom = `${(i / steps) * 100}%`;
    return line;
  }));
  grid.setAttribute("aria-hidden", "true");

  const spent = (c: BarColumn) => series.flatMap((s, i) => ((c.values[i] ?? 0) > 0 ? [{ ...s, text: format(c.values[i] ?? 0) }] : []));
  const lastSpent = columns.findLastIndex((c) => sum(c.values) > 0);
  const bars = columns.map((c, at) => {
    const stack = el("span", "ds-bars-stack", stacked.filter(({ i }) => (c.values[i] ?? 0) > 0).map(({ i, ...s }) => {
      const piece = paint(el("b"), s);
      piece.style.flexGrow = String(((c.values[i] ?? 0) / sum(c.values)) * WHOLE);
      return piece;
    }));
    stack.style.height = `${(sum(c.values) / most) * 100}%`;
    const isMarked = columns.length <= MOST_TICKS || at === 0 || (at + 1) % TICK_EVERY === 0;
    const bar = el("div", "ds-bars-col", [stack, isMarked ? el("em", undefined, [c.tick]) : null]);
    const parts = spent(c).map((p) => `${p.name} ${p.text}`).join(", ");
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", [`${c.title}: ${c.total}`, parts, c.note ?? ""].filter((t) => t !== "").join(". "));
    bar.tabIndex = at === (lastSpent < 0 ? columns.length - 1 : lastSpent) ? 0 : -1;
    return bar;
  });

  const tip = el("div", "ds-bars-tip");
  tip.setAttribute("aria-hidden", "true");
  tip.hidden = true;
  const area = el("div", "ds-bars-cols", bars);
  const box = el("div", "ds-bars", [grid, area, tip]);
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", label);

  function show(bar: HTMLElement | null): void {
    for (const b of bars) b.toggleAttribute("data-on", b === bar);
    const c = bar === null ? undefined : columns[bars.indexOf(bar as HTMLDivElement)];
    tip.hidden = c === undefined;
    if (bar === null || c === undefined) return;
    tip.replaceChildren(
      el("div", "ds-bars-tip-head", [el("span", undefined, [c.title]), el("strong", undefined, [c.total])]),
      ...spent(c).map((p) => el("div", undefined, [seriesKey(p), el("span", undefined, [p.name]), el("strong", undefined, [p.text])])),
      ...(c.note === undefined ? [] : [el("small", undefined, [c.note])]),
    );
    const start = area.offsetLeft + bar.offsetLeft;
    const right = start + bar.offsetWidth + TIP_GAP;
    const left = right + tip.offsetWidth <= box.clientWidth ? right : start - TIP_GAP - tip.offsetWidth;
    tip.style.left = `${Math.max(0, left)}px`;
  }
  const barOf = (target: EventTarget | null): HTMLElement | null => (target instanceof HTMLElement ? target.closest<HTMLElement>(".ds-bars-col") : null);
  const focused = (): HTMLElement | null => bars.find((b) => b === b.ownerDocument.activeElement) ?? null;

  area.addEventListener("pointerover", (e) => show(barOf(e.target)));
  area.addEventListener("pointerleave", () => show(focused()));
  area.addEventListener("focusin", (e) => {
    const bar = barOf(e.target);
    for (const b of bars) b.tabIndex = b === bar ? 0 : -1;
    show(bar);
  });
  area.addEventListener("focusout", () => show(null));
  area.addEventListener("keydown", (e) => {
    const at = bars.indexOf(focused() as HTMLDivElement);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: bars.length - 1 }[e.key];
    if (e.key === "Escape" && !tip.hidden) show(null);
    else if (at < 0 || next === undefined) return;
    else bars[Math.min(bars.length - 1, Math.max(0, next))]?.focus();
    e.preventDefault();
    e.stopPropagation();
  });
  return box;
}
