import { accentTone, fillFor, isGrayDot, type Oklch } from "@agentic/contracts";
import type { ColorDot, ColorPref, PanelKind, PanelPref, WindowFill, WindowKind } from "@agentic/contracts";

const FULL_FROM = 0.3;
const GRAY_STRENGTH = 0.3125;
const KEYS = [[315, 255], [405, 385], [495, 455], [585, 510], [675, 615]] as const;
const ANGLE = 0;
const HUE = 1;

function acrossKeys(value: number, from: 0 | 1, to: 0 | 1): number {
  const start = KEYS[0][from];
  const at = start + ((((value - start) % 360) + 360) % 360);
  const next = KEYS.findIndex((key) => at < key[from]);
  const [a, b] = [KEYS[next - 1]!, KEYS[next]!];
  return (a[to] + ((at - a[from]) * (b[to] - a[to])) / (b[from] - a[from])) % 360;
}

export const hueOf = (angle: number): number => acrossKeys(angle, ANGLE, HUE);
export const angleOf = (hue: number): number => acrossKeys(hue, HUE, ANGLE);

export function posOf(dot: ColorDot): { x: number; y: number } {
  const turn = (angleOf(dot.h) * Math.PI) / 180;
  const [x, y] = [Math.sin(turn), -Math.cos(turn)];
  const edge = Math.max(Math.abs(x), Math.abs(y));
  return { x: (x / edge) * dot.s, y: (y / edge) * dot.s };
}

export function dotAt(x: number, y: number): ColorDot {
  return { h: hueOf((Math.atan2(x, -y) * 180) / Math.PI), s: Math.min(1, Math.max(Math.abs(x), Math.abs(y))) };
}

export interface ColorPreset {
  readonly name: string;
  readonly dots: readonly ColorDot[];
}

export const PRESETS: readonly ColorPreset[] = [
  { name: "Graphite", dots: [{ h: 255, s: 0 }] },
  { name: "Sky", dots: [{ h: 240, s: 0.75 }] },
  { name: "Lagoon", dots: [{ h: 200, s: 0.75 }] },
  { name: "Moss", dots: [{ h: 150, s: 0.7 }] },
  { name: "Amber", dots: [{ h: 80, s: 0.85 }] },
  { name: "Coral", dots: [{ h: 35, s: 0.85 }] },
  { name: "Rose", dots: [{ h: 5, s: 0.75 }] },
  { name: "Dawn", dots: [{ h: 35, s: 0.85 }, { h: 250, s: 0.7 }] },
  { name: "Reef", dots: [{ h: 150, s: 0.7 }, { h: 235, s: 0.8 }] },
];

const oklch = (l: number, c: number, h: number): string => `oklch(${l.toFixed(3)} ${c.toFixed(3)} ${h.toFixed(1)})`;
const white = (alpha: number): string => `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
const black = (alpha: number): string => `rgba(0, 0, 0, ${alpha.toFixed(3)})`;
const ink = (alpha: number): string => `rgba(28, 27, 26, ${alpha.toFixed(3)})`;
const downward = (top: string, bottom: string): string => `linear-gradient(180deg, ${top}, ${bottom})`;

function mixed(colors: readonly string[]): string {
  return colors.length === 1 ? colors[0]! : `linear-gradient(135deg in oklab, ${colors.join(", ")})`;
}

export const swatch = (dots: readonly ColorDot[]): string => mixed(dots.map((d) => oklch(0.74, 0.15 * d.s, d.h)));

const css = ({ l, c, h }: Oklch): string => oklch(l, c, h);

export { fillFor, isGrayDot as isGray };

export function panelKind(color: ColorPref, kind: WindowKind): PanelKind {
  if (kind === "cards" || kind === "pill") return "off";
  return color.panel.kind ?? "glass";
}

export interface FillTones {
  readonly "--ds-fill": string;
  readonly "--ds-grain": string;
  readonly "--ds-win": string;
  readonly "--ds-glass": string;
  readonly "--ds-side": string;
  readonly "--ds-group": string;
  readonly "--ds-line": string;
  readonly "--ds-text": string;
  readonly "--ds-text-2": string;
  readonly "--ds-text-3": string;
  readonly "--ds-sel": string;
  readonly "--ds-accent": string;
  readonly "--ds-accent-fg": string;
  readonly "--ds-ctl": string;
  readonly "--ds-key": string;
  readonly "--ds-key-text": string;
  readonly "--ds-track": string;
  readonly "--ds-seg"?: string;
  readonly "--ds-ok"?: string;
  readonly "--ds-bad"?: string;
  readonly "--ds-bad-fg"?: string;
  readonly "--ds-bad-ctl"?: string;
}

export interface PanelTones {
  readonly "--ds-sheet": string;
  readonly "--ds-sheet-shadow": string;
  readonly "--ds-tile"?: string;
  readonly "--ds-tile-shadow"?: string;
}

export type Tones = Partial<FillTones & PanelTones>;

export interface Panel extends PanelPref {
  readonly kind: PanelKind;
}

function grainTile(grain: number): string {
  if (grain === 0) return "none";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><filter id="g" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="100%" height="100%" filter="url(#g)" opacity="${(grain * 0.5).toFixed(2)}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

function secondText(intensity: number, dark: boolean): Pick<FillTones, "--ds-text-2" | "--ds-text-3"> {
  const color = dark ? oklch(0.809 + 0.163 * Math.max(0, intensity - 0.4), 0.008, 80.7) : oklch(0.436 - 0.075 * Math.max(0, intensity - 0.8), 0.006, 78.3);
  return { "--ds-text-2": color, "--ds-text-3": color };
}

function brightSigns(intensity: number): Pick<FillTones, "--ds-ok" | "--ds-bad" | "--ds-bad-fg" | "--ds-bad-ctl"> {
  const lightness = 0.712 + 0.175 * intensity;
  return { "--ds-ok": oklch(lightness, 0.62 * (1 - lightness), 150), "--ds-bad": oklch(lightness, 0.62 * (1 - lightness), 27), "--ds-bad-fg": oklch(0.2, 0.03, 27), "--ds-bad-ctl": "transparent" };
}

function strength({ dots, intensity }: WindowFill): number {
  const colour = Math.min(1, Math.max(...dots.map((d) => d.s)) / FULL_FROM);
  return intensity * (GRAY_STRENGTH + (1 - GRAY_STRENGTH) * colour);
}

function fillTones(fill: WindowFill, solidPanel: boolean, dark: boolean): FillTones {
  const { dots, grain } = fill;
  const i = strength(fill);
  const first = dots[0]!;
  const tone = (d: ColorDot): string => (dark ? oklch(0.26 + 0.14 * i, 0.125 * i * d.s, d.h) : oklch(0.96 - 0.08 * i, 0.1 * i * d.s, d.h));
  const text = dark ? "#f3f2ef" : "#1c1b1a";
  return {
    "--ds-fill": mixed(dots.map(tone)),
    "--ds-grain": grainTile(grain),
    "--ds-win": tone(first),
    "--ds-glass": tone(first),
    "--ds-side": "transparent",
    "--ds-group": white(dark ? 0.07 : 0.6),
    "--ds-line": dark ? white(0.11) : ink(0.12),
    "--ds-text": text,
    ...secondText(i, dark),
    "--ds-sel": dark ? white(0.12) : ink(0.09),
    "--ds-accent": css(accentTone(first, dark)),
    "--ds-accent-fg": dark ? oklch(0.2, 0.03, first.h) : "#ffffff",
    "--ds-ctl": dark ? white(0.13) : solidPanel ? "#e3e2df" : "#ffffff",
    "--ds-key": dark ? white(0.16) : ink(0.16),
    "--ds-key-text": text,
    "--ds-track": dark ? white(0.13) : ink(0.16),
    ...(dark ? { "--ds-seg": black(0.18), ...brightSigns(i) } : {}),
  };
}

function glass(e: number, dark: boolean): PanelTones {
  const lift = 0.08 * Math.min(e, 0.5);
  const shade = dark ? black : (alpha: number): string => `rgba(28, 40, 46, ${alpha.toFixed(3)})`;
  return {
    "--ds-sheet": dark ? downward(black(0.1 + 0.3 * e), black(0.04 + 0.22 * e)) : downward(white(0.3 + 0.2 * e), white(0.45 + 0.25 * e)),
    "--ds-sheet-shadow": `inset 0 ${(1 + 2 * e).toFixed(1)}px ${(3 + 7 * e).toFixed(1)}px ${black(dark ? 0.2 + 0.4 * e : 0.08 + 0.16 * e)}, inset 0 0 0 0.5px ${black(dark ? 0.4 : 0.16)}, 0 1px 0 ${white(dark ? 0.14 : 0.75)}`,
    "--ds-tile": dark ? downward(white(0.13 + lift), white(0.07 + lift)) : downward(white(0.95), white(0.78)),
    "--ds-tile-shadow": `0 1px 2px ${shade(dark ? 0.28 : 0.12)}, 0 5px 12px -3px ${shade(dark ? 0.42 : 0.22)}`,
  };
}

function solid(dot: ColorDot, dark: boolean): PanelTones {
  const plain = dark ? "#1f1f1e" : "#ffffff";
  const tinted = dark ? oklch(0.235, 0.06 * dot.s, dot.h) : oklch(0.975, 0.03 * dot.s, dot.h);
  return { "--ds-sheet": isGrayDot(dot) ? plain : tinted, "--ds-sheet-shadow": "none" };
}

export function tones(fill: WindowFill, panel: Panel, dark: boolean): Tones {
  if (panel.kind === "off") return fillTones(fill, false, dark);
  return {
    ...fillTones(fill, panel.kind === "solid", dark),
    ...(panel.kind === "glass" ? glass(panel.depth, dark) : solid(panel.dot, dark)),
  };
}
