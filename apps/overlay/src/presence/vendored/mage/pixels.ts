import { ART, PALETTE } from "./art.js";
export const W = 182,
  H = 134,
  OX = 30,
  OY = 12;
export type Shift = (x: number, y: number) => readonly [number, number];
export type Swap = ReadonlyMap<number, number>;
export type Spot = readonly [x: number, y: number, angle: number];
export interface Hand {
  seen: Spot;
  from: Spot;
}
interface Part {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly px: Uint32Array;
}

const EXTRA = {
  gold: "ffd24a",
  pale: "fff4c2",
  hot: "ff9d3c",
  sky: "7fe3e0",
  lilac: "c9a2ff",
  rose: "ff8fa8",
  white: "fdfbfa",
  amber: "e7a958",
  ink: "271a36",
  glyph: "c8842e",
};
export const rgba = (h: string): number =>
  ((255 << 24) | (parseInt(h.slice(4), 16) << 16) | (parseInt(h.slice(2, 4), 16) << 8) | parseInt(h.slice(0, 2), 16)) >>> 0;
const PAL = PALETTE.map((h) => (h ? rgba(h) : 0));
export const K = Object.fromEntries(Object.entries(EXTRA).map(([k, v]) => [k, rgba(v)])) as Record<keyof typeof EXTRA, number>;

const swaps = (pairs: readonly (readonly [string, string])[]): Swap => new Map(pairs.map(([a, b]) => [rgba(a), rgba(b)]));
export const unpacked = new Map<string, Part>();
function part(name: string): Part {
  const known = unpacked.get(name);
  if (known) return known;
  const [x, y, w, h, data] = ART[name]!;
  const raw = atob(data),
    px = new Uint32Array(w * h);
  for (let i = 0, p = 0; i < raw.length; i += 2) {
    const n = raw.charCodeAt(i),
      c = PAL[raw.charCodeAt(i + 1)] ?? 0;
    for (let j = 0; j < n; j++) px[p++] = c;
  }
  const made = { x, y, w, h, px };
  unpacked.set(name, made);
  return made;
}
export const FAR = swaps([
  ["b76b42", "86493e"],
  ["86493e", "633136"],
  ["633136", "3b2132"],
  ["ceae8a", "9c7c66"],
  ["e7a958", "b76b42"],
]);
export const LIT = swaps([
  ["e49479", "f9b995"],
  ["efaa8a", "fedfb4"],
  ["c17664", "e49479"],
  ["edd2a5", "fbebcb"],
]);
const SHADE = rgba("4a284c"),
  SHADE_LIT = rgba("74385c");
export const GLOW = swaps([
  ["fbebcb", "fff4c2"],
  ["efd9ae", "ffd24a"],
  ["ceae8a", "e7a958"],
]);

export const rnd = (n: number): number => {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};
export const ease = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - (1 - t) ** 3);
export let buf = new Uint32Array(0);
export const wipe = (): void => {
  if (buf.length === 0) buf = new Uint32Array(W * H);
  else buf.fill(0);
};
let users = 0;
export function holdPixels(): () => void {
  users++;
  let holding = true;
  return () => {
    if (!holding) return;
    holding = false;
    if (--users > 0) return;
    unpacked.clear();
    buf = new Uint32Array(0);
  };
}
let clip = 999;
export const clipAt = (x = 999): void => {
  clip = x;
};
export const at = <T>(a: readonly T[], i: number): T => a[Math.min(a.length - 1, Math.max(0, i))]!;
export const turn = <T>(a: readonly T[], i: number): T => a[((i % a.length) + a.length) % a.length]!;
export const dot = (x: number, y: number, c: number): void => {
  if (x >= clip) return;
  x = Math.round(x) + OX;
  y = Math.round(y) + OY;
  if (x >= 0 && y >= 0 && x < W && y < H) buf[y * W + x] = c;
};
export const plus = (x: number, y: number, c: number, core = K.white): void => {
  dot(x - 1, y, c);
  dot(x + 1, y, c);
  dot(x, y - 1, c);
  dot(x, y + 1, c);
  dot(x, y, core);
};
interface Put {
  readonly map?: Swap | undefined;
  readonly warp?: Shift | undefined;
  readonly maxX?: number;
  readonly minX?: number;
}
export function put(name: string, dx = 0, dy = 0, { map, warp, maxX = 999, minX = -99 }: Put = {}): void {
  const p = part(name);
  const pad = warp ? 4 : 0;
  const lights = map === LIT && name.startsWith("h");
  for (let y = -pad; y < p.h + pad; y++)
    for (let x = -pad; x < p.w + pad; x++) {
      const X = x + p.x,
        Y = y + p.y;
      let sx = x,
        sy = y;
      if (warp) {
        const s = warp(X, Y);
        sx -= Math.round(s[0]);
        sy -= Math.round(s[1]);
        if (sx < 0 || sy < 0 || sx >= p.w || sy >= p.h) continue;
      }
      let c = p.px[sy * p.w + sx]!;
      if (c === 0 || X > maxX || X < minX) continue;
      if (map) c = map.get(c) ?? c;
      if (lights && c === SHADE && X < 47 && Y > 36) c = SHADE_LIT;
      dot(X + dx, Y + dy, c);
    }
}
const two = (v: number): number => Math.max(-2, Math.min(2, v));
const STAY = [0, 0] as const;
export const hat = (curl: number, brimL: number, brimR: number): Shift | undefined => {
  if (curl === 0 && brimL === 0 && brimR === 0) return undefined;
  const [tip, tipNear, left, leftNear, right, rightNear] = [curl, brimL, brimR].flatMap((v) => [[0, two(v)] as const, [0, two(v) * 0.5] as const]);
  return (x, y) => {
    if (y < 41 && x > 83) return (x > 91 ? tip : tipNear)!;
    if (x < 40 && y < 62) return (x < 30 ? left : leftNear)!;
    if (x > 88 && y > 44) return (x > 97 ? right : rightNear)!;
    return STAY;
  };
};
export const hem =
  (s: number): Shift =>
  (_x, y) => [y > 104 ? s : y > 98 ? s * 0.6 : y > 91 ? s * 0.3 : 0, 0];

function line(x0: number, y0: number, x1: number, y1: number): void {
  const A = rgba("3b2132"),
    B = rgba("86493e"),
    steep = Math.abs(y1 - y0) >= Math.abs(x1 - x0),
    n = Math.round(steep ? Math.abs(y1 - y0) : Math.abs(x1 - x0)) || 1;
  for (let i = 0; i <= n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n),
      y = Math.round(y0 + ((y1 - y0) * i) / n);
    if (steep) {
      dot(x - 1, y, A);
      dot(x, y, B);
      dot(x + 1, y, A);
    } else {
      dot(x, y - 1, A);
      dot(x, y, B);
      dot(x, y + 1, A);
    }
  }
}
export const DIM = swaps([
  ["fedfb4", "c9c4cf"],
  ["f9c15c", "9b95a6"],
  ["e7a958", "8a8496"],
  ["cb7d45", "6d6679"],
  ["b76b42", "6d6679"],
]);
export const COLD = swaps([
  ["f9c15c", "7fe3e0"],
  ["e7a958", "5ac2b9"],
  ["cb7d45", "336a73"],
  ["b76b42", "336a73"],
]);
export function staff(gx: number, gy: number, angle: number, flare = 0, up = 16, down = 29, map?: Swap): readonly [number, number] {
  const s = Math.sin(angle),
    c = Math.cos(angle);
  line(gx - s * up, gy - c * up, gx + s * down, gy + c * down);
  const sx = Math.round(gx - s * (up + 5)),
    sy = Math.round(gy - c * (up + 5));
  put("star", sx - 28, sy - 64, { map });
  if (flare)
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4,
        r = 9 + flare + (k & 1);
      for (let j = 0; j < (k & 1 ? 1 : 2); j++) dot(sx + Math.cos(a) * (r + j), sy + Math.sin(a) * (r + j), flare > 2 ? K.pale : K.gold);
    }
  return [sx, sy];
}
export function leg(hx: number, hy: number, fx: number, fy: number, boot: string, far = false): void {
  const A = K.ink,
    B = far ? rgba("3b2132") : rgba("4a284c"),
    ax = fx + 3,
    top = Math.round(hy),
    bot = fy - 7;
  for (let y = top; y <= bot; y++) {
    const t = (y - top) / Math.max(1, bot - top),
      x = Math.round(hx + (ax - hx) * t);
    dot(x - 3, y, A);
    for (let i = -2; i < 2; i++) dot(x + i, y, B);
    dot(x + 2, y, A);
  }
  put(boot, fx - 5, fy - 13, { map: far ? FAR : undefined });
}

const REST: Spot = [35, 86, 0.2];
export const newHand = (): Hand => ({ seen: REST, from: REST });
export function carry(
  hand: Hand,
  x: number,
  y: number,
  a: number,
  n: number,
  flare = 0,
  up?: number,
  down?: number,
  map?: Swap,
): readonly [number, number] {
  if (n === 0) hand.from = hand.seen;
  const { from } = hand;
  if (n < 7) {
    const t = ease((n + 1) / 7),
      h = Math.hypot(x - from[0], y - from[1]) > 6 ? Math.sin(t * Math.PI) * 9 : 0;
    x = Math.round(from[0] + (x - from[0]) * t);
    y = Math.round(from[1] + (y - from[1]) * t - h);
    a = from[2] + (a - from[2]) * t;
    if (h > 1) {
      dot(x + 3, y + 10, K.gold);
      dot(x - 4, y + 4, K.pale);
    }
  }
  hand.seen = [x, y, a];
  return staff(x, y, a, flare, up, down, map);
}
