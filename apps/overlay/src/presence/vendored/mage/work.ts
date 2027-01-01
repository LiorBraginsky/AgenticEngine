import { at, dot, ease, GLOW, type Hand, hat, K, LIT, plus, put, rgba, rnd, staff, turn } from "./pixels.js";
import { figure, FX, FY } from "./figures.js";
import type { FigureName } from "./types.js";
function sleeve(x0: number, top: number, bot: number): void {
  const A = K.ink,
    B = rgba("74385c"),
    D = rgba("4a284c"),
    R = rgba("9a5276"),
    x1 = 58;
  for (let x = x0; x <= x1; x++) {
    const t = (x - x0) / (x1 - x0),
      a = Math.round(top + (79 - top) * t),
      b = Math.round(bot - 2 + (88 - bot) * Math.min(1, t * 1.15));
    for (let y = a; y <= b; y++) dot(x, y, y === a ? (x < 52 ? A : B) : y === b ? A : y === a + 1 && x < 54 ? R : y > b - (b - a) * 0.38 ? D : B);
  }
}
export const WORK = 96;
const RETURN: readonly (readonly [number, number])[] = [
  [45, 88],
  [39, 87],
  [34, 91],
];
const LINES: readonly (readonly [number, number, number])[] = [
  [94, 34, 48],
  [97, 33, 48],
];
export function working(f: number, hand: Hand, name: FigureName, { blink = false, intro = 99 } = {}): void {
  const c = ((f % WORK) + WORK) % WORK;
  let hx = 0,
    hy = 0,
    face = "head_down",
    bob = 0,
    curl = 0,
    glow = false,
    ang = 0;
  const lift = Math.round(Math.sin(f / 7) * 2);
  let flare = 0;
  const wr = c < 36 ? c : -1;
  let nib: readonly [number, number] | null = null;
  if (wr >= 0) {
    const l = Math.floor(wr / 18),
      q = wr % 18,
      [ly, a, b] = at(LINES, l);
    if (q < 15) {
      const nx = a + Math.round(((b - a) * q) / 14) + turn([0, 1, 0, -1], q) * (q < 13 ? 1 : 0),
        ny = ly - (q % 4 === 1 ? 2 : q % 4 === 2 ? 1 : 0);
      nib = [nx, ny];
    } else {
      const [nx, ny] = at(RETURN, q - 15);
      nib = [nx, ny + l * 3];
    }
    hx = nib[0] - 39;
    hy = nib[1] - 92;
    bob = q > 14 ? 0 : 1;
    curl = q < 2 ? 1 : 0;
    if (wr % 12 > 8) face = "head_mut";
  } else if (c < 42) {
    const q = at([1, 2, -3, -9, -12, -11], c - 36);
    hy = q;
    hx = at([2, 3, 0, -3, -5, -5], c - 36);
    bob = at([1, 1, 0, -2, -2, -1], c - 36);
    curl = at([0, -1, -1, 1, 3, 2], c - 36);
    face = c < 38 ? "head_half" : "head_wow";
    glow = c > 37;
  } else if (c < 60) {
    hy = -10 + Math.round(Math.sin(c * 0.9) * 1.4);
    hx = -5 + Math.round(Math.cos(c * 0.9) * 2);
    face = "head_left";
    glow = true;
    bob = -1 + (c % 8 < 4 ? 0 : 1);
    curl = c % 8 < 4 ? 1 : -1;
  } else if (c < 84) {
    hy = at([-10, -11, -12, -8, -4, -3], Math.min(5, c - 60));
    hx = -4;
    face = c < 74 ? "head_wow" : "head_left";
    glow = c < 70;
    bob = at([0, 1, -2, -2, -1, 0], Math.min(5, c - 60));
    curl = at([0, -1, 2, 3, 2, 1, 0, -1, -1, 0], Math.min(9, c - 60));
  } else {
    hy = at([-3, -4, -6, -6, -4, -2, -1, 0, 0, 0, 0, 0], c - 84);
    hx = at([-4, -4, -4, -4, -4, -5, -5, -5, -5, -5, -5, -5], c - 84);
    face = c < 90 ? "head_left" : "head_down";
    bob = c < 88 ? -1 : 0;
    curl = c < 88 ? 1 : 0;
  }

  if (c >= 54 && c < 72) {
    const q = at([0.05, 0.12, 0.2, 0.26, 0.28, 0.28, 0.1, -0.34, -0.42, -0.38, -0.34, -0.3, -0.24, -0.16, -0.1, -0.04, 0, 0], c - 54);
    ang = q;
    flare = at([0, 0, 0, 0, 0, 0, 0, 1, 4, 3, 2, 1], c - 54) || 0;
  }
  if (blink) face = "head_blink";
  let sx = -12,
    sy = 92 + lift,
    drop: number | null = 0;
  if (intro < 12) {
    const t = ease(intro / 9);
    sx = Math.round(34 + (sx - 34) * t);
    sy = Math.round(88 + (sy - 88) * t - Math.sin(t * Math.PI) * 10);
    ang = 0.2 * (1 - t);
    bob = at([3, 4, 2, 0, -1, -1, 0, 0, 1, 1, 0, 0], intro);
    curl = at([-2, -2, -2, 0, 1, 2, 1, 0, -1, 0, 0, 0], intro);
    face = intro < 4 ? "head" : "head_down";
    drop = [null, -20, -13, -6, 0, -2, 0, 0, 0, 0, 0, 0][intro] ?? null;
    hx = -5;
    hy = intro < 9 ? -6 : -3;
  }
  const warp = hat(curl, bob < 0 ? 1 : 0, bob < 0 ? 1 : 0);
  staff(sx, sy, ang, flare, 18, 22);
  hand.seen = [sx, sy, ang];

  for (let k = 0; k < 2; k++) {
    const a = f / 4 + k * Math.PI;
    if (Math.sin(a) > -0.3) dot(sx + Math.cos(a) * 5, sy + 6 + Math.sin(a) * 2, K.gold);
  }
  put("seat", 0, 0, { map: glow ? LIT : undefined });
  put(face, 0, bob, { warp, map: glow ? LIT : undefined });
  if (drop === null) {
    for (let x = 32; x < 78; x += 3) if (rnd(x + f) < 0.5) dot(x, 90 - rnd(x * 7 + f) * 14, rnd(x) < 0.5 ? K.gold : K.pale);
  } else put("book", 0, drop, { map: glow ? GLOW : undefined });

  const upto = wr >= 0 ? wr : 36;
  if (c < 50 && intro > 11)
    LINES.forEach(([y, a, b], l) => {
      for (let x = a; x <= b; x++) {
        const t = l * 18 + ((x - a) / (b - a)) * 15;
        if (t > upto || rnd(x * 3 + l) < 0.25) continue;
        dot(x, y - (rnd(x + l * 9) < 0.3 ? 1 : 0), c > 36 ? (c & 1 ? K.hot : K.gold) : K.glyph);
      }
    });
  if (drop === 0) put("handR", 0, 0);
  if (c >= 38 && c < 66)
    for (let k = 0; k < 14; k++) {
      const t = ((c - 38) / 16 + k / 14) % 1;
      if (c < 54 ? (c - 38) / 10 < t : (c - 54) / 12 > t) continue;
      const r = 9 * (1 - t * 0.5),
        a = t * 9 + k,
        x = 42 + (FX - 42) * t + Math.cos(a) * r * 0.6,
        y = 92 - 20 * t - Math.sin(t * 3.14) * 9 + Math.sin(a) * r * 0.4;
      if (k % 5 === 0) plus(x, y, K.gold, K.white);
      else dot(x, y, k % 3 ? K.gold : K.pale);
    }

  const qx = 4 + hx,
    qy = hy - 2;
  if (intro > 6) put("quill", 27 + qx + (wr >= 0 && wr % 4 > 1 ? 1 : 0), 65 + qy);
  sleeve(47 + qx, 80 + qy, 95 + qy);
  put("armL", qx, qy, { map: glow ? LIT : undefined, maxX: 46 });
  if (nib && intro > 11) {
    const [nx, ny] = nib;
    for (let k = 1; k < 5; k++) {
      dot(nx, ny - k, k < 3 ? K.ink : rgba("b76b42"));
      if (k > 2) dot(nx + 1, ny - k, K.ink);
    }
    dot(nx, ny, K.ink);
    if (wr % 18 < 15 && wr % 6 < 3 && wr > 3) {
      const s = wr % 6;
      let x = nx - 1,
        y = ny - 1;
      for (let k = 0; k < 4 + s * 2; k++) {
        dot(x, y, k % 3 ? rgba("2a495b") : K.sky);
        dot(x, y - 1, K.sky);
        x -= 1;
        y += at([-2, 1, -1, 2], (k + s) % 4);
        y = Math.max(ny - 6, Math.min(ny + 1, y));
      }
      plus(nx - 1, ny - 1, K.sky, K.white);
    }
  }
  if (c >= 36 && c < 41 && intro > 11)
    for (let l = 0; l < 2; l++) {
      let y = 90;
      for (let x = 32; x < 52; x++) {
        y += Math.round((rnd(x + c * 7 + l * 40) - 0.5) * 4);
        y = Math.max(84, Math.min(95, y));
        dot(x, y + l, l ? K.sky : K.white);
      }
    }
  if (c >= 42 && c < 62) figure(name, (c - 42) / 17, -1, 0);
  else if (c >= 62 && c < 86) {
    const j = c - 62;
    figure(name, 1, 99, at([2, -3, -5, -4, -2, -1, 0], Math.min(6, j)) + (j > 6 ? Math.round(Math.sin(j / 3)) : 0));
    for (let k = 0; k < 10 && j < 7; k++) {
      const a = k * 0.628,
        r = 8 + j * 2;
      if ((k + j) % 3) dot(FX + Math.cos(a) * r, FY + Math.sin(a) * r * 0.9, j < 3 ? K.pale : K.gold);
    }
    if (j > 6) {
      const k = Math.floor(j / 4),
        a = rnd(k) * 6.28;
      if (j % 4 < 3) plus(FX + Math.cos(a) * 10, FY + Math.sin(a) * 9, j % 4 === 1 ? K.pale : K.gold, K.white);
    }
  } else if (c >= 86) figure(name, 1, (c - 85) / 10, 0);
}
