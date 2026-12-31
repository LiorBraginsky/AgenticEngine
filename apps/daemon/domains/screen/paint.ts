import { accentTone, type ColorPref, fillFor, isGrayDot, type Oklch, type ScreenPaint } from "@agentic/contracts";

type Rgb = [number, number, number];

const curved = (v: number): number => Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));

export function toRgb({ l, c, h }: Oklch): Rgb {
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    curved(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
    curved(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
    curved(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short),
  ];
}

export interface Look {
  theme: "system" | "light" | "dark";
  color: ColorPref;
}

export function paintFor({ theme, color }: Look): ScreenPaint {
  const dot = fillFor(color, "windows").dots[0];
  if (dot === undefined || isGrayDot(dot)) return { light: null, dark: null };
  const tone = (dark: boolean): Rgb => toRgb(accentTone(dot, theme === "system" ? dark : theme === "dark"));
  return { light: tone(false), dark: tone(true) };
}
