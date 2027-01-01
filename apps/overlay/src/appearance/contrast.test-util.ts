type Rgb = readonly [number, number, number];
interface Paint {
  readonly rgb: Rgb;
  readonly alpha: number;
}

const STEPS = 16;
const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clip = (c: number): number => Math.min(1, Math.max(0, c));
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function oklab(css: string): Rgb {
  const [l, c, h] = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(css)!.slice(1).map(Number) as [number, number, number];
  const turn = (h * Math.PI) / 180;
  return [l, c * Math.cos(turn), c * Math.sin(turn)];
}

function fromOklab([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    toGamma(clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    toGamma(clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  ];
}

function flat(css: string): Paint {
  if (css.startsWith("oklch")) return { rgb: fromOklab(oklab(css)), alpha: 1 };
  if (css.startsWith("#")) return { rgb: [1, 3, 5].map((at) => parseInt(css.slice(at, at + 2), 16) / 255) as unknown as Rgb, alpha: 1 };
  const parts = /^rgba\(([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+)\)$/.exec(css);
  if (parts === null) throw new Error(`not a colour this test reads: ${css}`);
  const [r, g, b, alpha] = parts.slice(1).map(Number) as [number, number, number, number];
  return { rgb: [r / 255, g / 255, b / 255], alpha };
}

export function paints(css: string): Paint[] {
  const gradient = /^linear-gradient\((135deg in oklab|180deg), (.*)\)$/.exec(css);
  if (gradient === null) return [flat(css)];
  const stops = gradient[2]!.split(/, (?=oklch|rgba)/);
  if (gradient[1] === "180deg") return stops.map(flat);
  const labs = stops.map(oklab);
  return labs.slice(1).flatMap((to, n) =>
    Array.from({ length: STEPS + 1 }, (_, step) => ({ rgb: fromOklab(blend(labs[n]!, to, step / STEPS)), alpha: 1 })));
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(toLinear) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function lowestContrast(text: string, layers: readonly string[]): number {
  const [first, ...rest] = layers.map(paints);
  const seen = rest.reduce<Rgb[]>((below, layer) => below.flatMap((rgb) => layer.map((p) => blend(rgb, p.rgb, p.alpha))), first!.map((p) => p.rgb));
  const ink = luminance(flat(text).rgb);
  return Math.min(...seen.map((rgb) => {
    const back = luminance(rgb);
    return (Math.max(ink, back) + 0.05) / (Math.min(ink, back) + 0.05);
  }));
}

function toOklab(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(toLinear) as unknown as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

const rgba = ({ rgb, alpha }: Paint): string => `rgba(${rgb.map((c) => (c * 255).toFixed(4)).join(", ")}, ${alpha.toFixed(4)})`;

export const mixed = (one: string, other: string, percent: number): string =>
  rgba({ rgb: fromOklab(blend(toOklab(flat(other).rgb), toOklab(flat(one).rgb), percent / 100)), alpha: 1 });

export const sheer = (css: string, percent: number): string => rgba({ rgb: flat(css).rgb, alpha: (flat(css).alpha * percent) / 100 });
