import {
  at,
  buf,
  carry,
  clipAt,
  COLD,
  DIM,
  dot,
  H,
  type Hand,
  hat,
  hem,
  K,
  leg,
  OY,
  plus,
  put,
  rgba,
  rnd,
  type Shift,
  staff,
  turn,
  W,
} from "./pixels.js";
const STEP: readonly (readonly [number, number, string])[] = [
  [-13, 0, "boot_heel"],
  [-7, 0, "boot_flat"],
  [0, 0, "boot_flat"],
  [7, 0, "boot_flat"],
  [13, 0, "boot_toe"],
  [10, -6, "boot_toe"],
  [0, -7, "boot_toe"],
  [-10, -5, "boot_heel"],
];
const BOB = [0, 2, 0, -2, 0, 2, 0, -2];
function walk(f: number): void {
  const i = f & 7,
    bob = turn(BOB, i),
    late = turn(BOB, i - 1),
    later = turn(BOB, i - 2);
  const far = turn(STEP, i),
    near = turn(STEP, i + 4),
    swing = Math.cos((i * Math.PI) / 4),
    sway = -Math.sin((i * Math.PI) / 4);

  const gx = 34 - Math.round(3 * swing),
    gy = 86 + late,
    ang = 0.16 - 0.2 * swing;
  leg(66, 102 + bob, 66 + near[0], 116 + near[1], near[2], true);
  staff(gx, gy, ang, 0, 16, 29 - (i > 3 ? 3 : 0));
  put("armL", gx - 36, gy - 86, { warp: (x) => [x > 46 ? (36 - gx) * 0.7 : 0, 0] });
  leg(60, 102 + bob, 60 + far[0], 117 + far[1], far[2], false);
  put("torso", -1, bob, { warp: hem(Math.round(2 * sway) + 1) });
  put("head", -3, bob + (i % 4 === 1 ? 1 : 0), { warp: hat(later - bob, bob - late, late - bob) });
  put("armR_hat", -3, bob + (i % 4 === 1 ? 1 : 0), { warp: (_x, y) => [y > 78 ? -1 : 0, 0] });
}

const BR = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0],
  LAG = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0];
const breath = (f: number, slow = 2): readonly [number, number] => [turn(BR, Math.floor(f / slow)), turn(LAG, Math.floor(f / slow))];
function feet(tap = false): void {
  leg(56, 103, 54, 116, tap ? "boot_heel" : "boot_flat");
  leg(74, 103, 74, 117, "boot_front");
}
const squash = (d: number): Shift | undefined => (d > 0 ? (_x, y) => [0, y > 98 ? -Math.min(d, 4) : 0] : undefined);
export function stand(f: number, hand: Hand, { blink = false, drop = 0, handUp = false, look = "head", n = 99 } = {}): void {
  let [br, lag] = breath(f);
  br += drop;
  lag += drop;
  feet();
  carry(hand, 35, 86 + Math.round(br / 2), 0.2, n);
  put("torso", 0, br, { warp: squash(drop) });
  put(blink ? "head_blink" : look, 0, br, { warp: hat(lag - br, 0, lag - br) });
  put("armL", 0, br);
  put(handUp ? "armR_hat" : "armR_low", 0, br);
}
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, c: number, gap = 0): void => {
  const k = Math.ceil(r * (a1 - a0));
  for (let i = 0; i <= k; i++) if (!gap || i % gap) dot(cx + Math.cos(a0 + ((a1 - a0) * i) / k) * r, cy + Math.sin(a0 + ((a1 - a0) * i) / k) * r, c);
};
const enter = (n: number): number => at([3, 4, 2, -1, -2, -1, 0], n);

export function listening(f: number, hand: Hand, { blink = false, n = 99, level = 0.6 } = {}): void {
  const c = n % 110,
    chin = c >= 46 && c < 100,
    k = c >= 46 ? c - 46 : c,
    [b0] = breath(f);
  const e =
      n < 7
        ? enter(n)
        : c >= 42 && c < 46
          ? at([1, 2, 3, 3], c - 42)
          : chin && k < 5
            ? at([1, -2, -2, -1, 0], k)
            : c >= 100 && c < 104
              ? at([3, 2, 0, -1], c - 100)
              : 0,
    br = b0 + e;
  for (let i = 0; i < 3; i++) {
    const p = (f * 0.9 + i * 11) % 33,
      x = -26 + p;
    if (rnd(Math.floor((f * 0.9 + i * 11) / 33) + i) < level + 0.3)
      arc(x - 12, 66, 14, -0.55, 0.55, p > 26 ? rgba("336a73") : p < 5 ? rgba("336a73") : K.sky);
  }
  feet();
  const pulse = Math.floor(f / 4) % 3 === 0;
  carry(hand, 18, 88, 0, n, pulse ? 1 : 0, 18, 26, COLD);
  const lean = chin ? 0 : -2,
    bow: Shift = (_x, y) => (y < 90 ? [lean, 0] : y < 100 ? [Math.round(lean / 2), 0] : [0, 0]);
  if (chin) {
    const nod = k > 12 && k % 20 < 3 ? 1 : 0,
      h = br + nod,
      up = k > 3 ? -1 : 0;
    put("chin", 0, br, { warp: squash(e) });
    put(blink ? "two_blink" : k > 24 && k < 36 ? "two_left" : "two", 0, h + up, { warp: hat(-nod * 2 + (k < 5 ? 2 : 0), 0, nod ? -1 : 0) });
    put("chinhand", 0, h + up);
  } else {
    put("torso", 0, br, { warp: e ? squash(e) : bow });
    const h = br + (c % 24 < 3 && c > 8 ? 1 : 0);
    put(blink ? "head_blink" : "head_ear", lean, h, { warp: hat(h - br ? -1 : 0, 0, 0) });
    put("armR_low", lean, br);
    put("armL_up", lean + (c % 24 < 12 ? 0 : 1), br);
  }
}

function openBook(x: number, y: number, f: number): void {
  const A = K.ink,
    cov = rgba("86493e"),
    pg = rgba("fbebcb"),
    sh = rgba("edd2a5"),
    ln = rgba("bf9d7d");
  for (let i = -13; i <= 13; i++) {
    const s = Math.abs(i),
      d = s < 2 ? 2 : s < 5 ? 1 : 0,
      t = y - 8 + d,
      b = y + 7 + d;
    for (let j = t - 1; j <= b + 2; j++)
      dot(x + i, j, j < t || j === b + 2 || s === 13 ? A : j > b || s === 12 ? cov : i === 0 ? ln : s < 3 ? sh : pg);
    if (s > 3 && s < 11) for (let j = 0; j < 4; j++) if ((i * 7 + j * 5 + Math.floor(f / 12) * 3) % 5) dot(x + i, t + 3 + j * 3, ln);
  }
  const p = f % 12;
  if (p < 7) {
    const w = at([11, 9, 5, 0, -5, -9, -11], p),
      up = at([1, 3, 5, 6, 5, 3, 1], p),
      s = Math.sign(w) || 1,
      m = Math.abs(w);
    for (let i = 0; i <= m; i++) {
      const l = Math.round((up * i) / (m || 1));
      for (let j = y - 7 - l; j <= y + 7 - l; j++) dot(x + i * s, j, i === m ? A : j === y - 7 - l ? A : p < 3 ? K.pale : pg);
    }
    if (!m) for (let j = y - 13; j < y + 3; j++) dot(x, j, A);
  }
}
const GLYPHS = [
  ".ggg.|g...g|....g|..gg.|..g..|.....|..g..",
  "..g..|.g.g.|g...g|.g.g.|..g..",
  "g...g|.g.g.|..g..|.g.g.|g...g",
  ".ggg.|g.g.g|ggggg|g.g.g|.ggg.",
];
export function thinking(f: number, hand: Hand, { blink = false, n = 99 } = {}): void {
  const [b0, lag] = breath(f, 3),
    e = n < 7 ? enter(n) : 0,
    br = b0 + e,
    c = n % 84,
    far = c > 30 && c < 62,
    tap = c > 34 && c < 56 && c % 6 < 3;
  feet(tap);
  carry(hand, 102, 92 + Math.round(Math.sin(f / 8)), 0, n, 0, 12, 24, COLD);
  const flick = f % 12 < 3,
    bx = 9,
    byy = 84 + Math.round(Math.sin(f / 9) * 2);
  put("torso", 0, br, { warp: squash(e) });
  put(blink ? "head_blink" : far ? "head_up" : "head_left", far ? 1 : 0, br + (far ? -1 : 0), {
    warp: hat(lag - b0 + (c === 31 || c === 32 ? 2 : 0), 0, 0),
  });
  put("armR_low", 0, br);
  put("armL_up", 2, br + 9, { minX: 46 });
  put("armL_up", (flick ? -3 : 0) - 1, br + 9 + (flick ? -1 : 0));
  if (n > 3) {
    openBook(bx, byy, f);
    for (let i = 0; i < 3; i++) {
      const q = (f + i * 20) % 60,
        g = turn(GLYPHS, Math.floor((f + i * 20) / 60) + i).split("|"),
        x = bx - 2 + at([-9, 2, 10], i) + Math.round(Math.sin(q / 6 + i) * 2),
        y = byy - 15 - q * 0.55;
      if (q < 50)
        g.forEach((r, j) =>
          [...r].forEach((ch, k) => {
            if (ch === "g" && !(q > 38 && (j + k + q) % 2) && !(q < 4 && (j + k) % 2)) dot(x + k, y + j, q > 30 ? rgba("5ac2b9") : K.sky);
          }),
        );
    }
  } else for (let i = 0; i < 16; i++) dot(bx + (rnd(i + f) - 0.5) * 30, 84 + (rnd(i * 3 + f) - 0.5) * 22, i % 2 ? K.sky : K.pale);
}

const MOUTHS = ["two_talk1", "two_talk2", "two_talk3", "two_talk1", "two", "two_talk3", "two_talk1", "two_talk2", "two_talk1", "two"];
export function speaking(hand: Hand, { blink = false, n = 99, level = -1 } = {}): void {
  const e = n < 7 ? enter(n) : 0,
    c = n % 72,
    beat = c % 18,
    hop = at([0, 1, -2, -2, -1, 0], beat),
    br = e + hop,
    open = c < 54,
    talk = level < 0 ? turn(MOUTHS, Math.floor(n / 2)) : level < 0.05 ? "two" : level < 0.25 ? "two_talk1" : level < 0.5 ? "two_talk2" : "two_talk3";
  feet();
  const lift = open ? at([0, 2, -5, -6, -5, -4, -3, -3, -2, -2, -1, 0], beat) : 0,
    gy = 86 + Math.round(br / 2) + (c >= 54 ? at([0, 1, -3, -5, -5, -4, -2, 0], c - 54) : 0);
  const tip = carry(hand, 35, gy, 0.2 + (beat < 6 ? 0.06 : 0), n, 1 + (beat < 4 ? 3 - beat : 0));
  for (let i = 0; i < 2; i++) {
    const r = 9 + ((n + i * 9) % 18) * 1.1;
    arc(tip[0], tip[1], r, 2.2, 4.3, r > 22 ? rgba("b76b42") : r > 16 ? K.amber : K.gold, r > 19 ? 2 : 0);
  }
  put("torso", 0, br, { warp: squash(br) });
  put(blink && talk !== "two" ? "two_talkb" : talk, c > 36 && c < 54 ? 1 : 0, br, {
    warp: hat(at([0, -2, 1, 2, 1, 0], beat), hop < 0 ? 1 : 0, hop < 0 ? 1 : 0),
  });
  put("armL", 0, gy - 86);
  if (open) put("armR_open", beat > 2 && beat < 9 ? 1 : 0, br + lift);
  else put("armR_low", 0, br);
}

export function mute(f: number, hand: Hand, { n = 99 } = {}): void {
  const e = n < 7 ? enter(n) : 0,
    [b0] = breath(f, 4),
    br = b0 + e,
    c = f % 46,
    shake = n > 7 && n < 13 ? (n % 2 ? 1 : -1) : 0;
  feet();
  carry(hand, 14, 92, 0, n, 0, 18, 24, DIM);
  put("torso", 0, br, { warp: squash(e) });
  put("head_mute", shake, br + 1, { warp: hat(-1, -1, -1) });
  put("armR_hat", -2 + shake, br + 1);
  put("armL_up", 1 + shake, br + 1);
  const G = rgba("9b95a6"),
    D = rgba("6d6679");
  if (c < 20) arc(-22 + c * 1.3 - 12, 62, 13, -0.5, 0.5, G);
  else if (c < 34)
    for (let i = -4; i <= 4; i++) {
      const q = c - 20;
      dot(5 - q * 0.5 * rnd(i + 20) + (i % 2), 62 + i * 1.6 + q * q * 0.12 * (1 + rnd(i + 9)), q > 8 ? D : G);
    }
}

function pile(): void {
  const book = (x0: number, x1: number, y: number, c: number, d: number): void => {
    for (let y1 = y; y1 < y + 8; y1++)
      for (let x = x0; x <= x1; x++) {
        const edge = y1 === y || y1 === y + 7 || x === x0 || x === x1;
        dot(
          x,
          y1,
          edge
            ? K.ink
            : x > x1 - 4
              ? d
              : y1 === y + 1
                ? c
                : x < x0 + 3
                  ? c
                  : y1 > y + 1 && y1 < y + 5 && x < x1 - 4
                    ? y1 === y + 3
                      ? rgba("ceae8a")
                      : rgba("efd9ae")
                    : c,
        );
      }
  };
  book(56, 92, 110, rgba("336a73"), rgba("274456"));
  book(60, 88, 103, rgba("b76b42"), rgba("86493e"));
}
const SKY: readonly (readonly [number, number, number])[] = [
  [2, 40, 0],
  [14, 22, 9],
  [26, 30, 17],
  [38, 12, 5],
  [-12, 54, 13],
  [-4, 18, 22],
  [12, 62, 27],
];
export function idle(f: number, hand: Hand, { blink = false, n = 99, look = "" } = {}): void {
  const c = n % 300,
    doze = c > 190 && c < 282,
    [b0, lag] = breath(f, doze ? 4 : 3),
    e = n < 6 ? at([-5, -2, 1, 2, 1, 0], n) : 0;
  const nod = doze ? at([0, 1, 1, 2, 2, 3], Math.floor((c - 190) / 3)) - (c > 276 ? 3 : 0) + (c > 225 && c < 229 ? -2 : 0) : 0,
    h = b0 + Math.max(-1, nod) + e;
  SKY.forEach(([x, y, p], i) => {
    const q = (f + p * 3) % 56;
    if (n < i * 3 + 4) return;
    if (q < 12) plus(x, y, K.gold, K.white);
    else if (q < 40) dot(x, y, i % 2 ? K.gold : K.pale);
  });
  const s = c % 150;
  if (s >= 90 && s < 104 && !doze) {
    const q = s - 90;
    for (let j = 0; j < 7; j++) if (q - j >= 0) dot(40 - (q - j) * 4, 4 + (q - j) * 3, j < 2 ? K.white : j < 4 ? K.pale : K.gold);
  }
  const sw = turn([0, 0, -1, -1, -2, -2, -1, -1, 0, 0, 1, 1], Math.floor(f / 2)) * (doze ? 0 : 1),
    sw2 = turn([1, 1, 0, 0, -1, -1, 0, 0], Math.floor(f / 3)) * (doze ? 0 : 1);
  pile();
  put("idleL", sw, e - (sw < -1 ? 1 : 0));
  put("idleR", sw2, e);
  const follow = hat(lag - b0 + (nod > 1 ? 1 : 0), 0, 0),
    head = h - e,
    neck = [0, Math.round(head / 2)] as const;
  const warp: Shift = (x, y) => (y < 88 ? [0, head + (follow?.(x + 4, y)[1] ?? 0)] : y < 91 ? neck : [0, 0]);
  put("idle", 0, e, { warp: head === 0 && !follow ? undefined : warp });
  const face = doze ? (c < 196 ? "half" : "blink") : blink ? "blink" : look !== "" ? look : s > 88 && s < 108 ? "left" : "";
  if (face !== "" && face !== "front") put("idle_" + face, 0, h);
  if (doze && c > 200)
    for (let i = 0; i < 2; i++) {
      const q = (c + i * 14) % 28,
        x = 30 - q * 0.7,
        y = 44 - q;
      if (q < 24) {
        const z = q > 10 ? 4 : 3;
        for (let k = 0; k < z; k++) {
          dot(x + k, y, K.sky);
          dot(x + k, y + z - 1, K.sky);
          dot(x + z - 1 - k, y + k, K.sky);
        }
      }
    }
  hand.seen = [51, 92, 0.05];
}

export function dash(f: number, { k = 0.5, step = 0 } = {}): void {
  walk(step);
  const src = buf.slice(),
    p = Math.sin(Math.min(1, k * 1.1) * Math.PI),
    lean = 0.03 + 0.1 * p;
  buf.fill(0);
  const shade = [K.lilac, rgba("9a5276"), rgba("5ac2b9")],
    ground = 117 + OY;
  const copy = (off: number, mode: number): void => {
    for (let y = 0; y < H; y++) {
      const s = Math.round((ground - y) * lean);
      for (let x = 0; x < W; x++) {
        const v = src[y * W + x]!;
        if (!v) continue;
        const X = x - s + off;
        if (X < 0 || X >= W) continue;
        if (mode < 0) buf[y * W + X] = v;
        else if ((X + y * (mode + 1)) % (mode + 2) === 0) buf[y * W + X] = at(shade, mode);
      }
    }
  };
  const g = Math.round(13 * p);
  if (g > 2) {
    copy(g * 3, 2);
    copy(g * 2, 1);
    copy(g, 0);
  }
  copy(0, -1);
  for (let i = 0; i < 9; i++) {
    const y = 30 + rnd(i * 5 + f) * 84,
      l = 8 + rnd(i + f * 3) * 20 * p,
      x0 = 92 + rnd(i * 9 + f) * 22;
    for (let j = 0; j < l; j++) dot(x0 + j, y, i % 3 ? K.gold : K.pale);
  }
  for (let i = 0; i < 12; i++) {
    const x = 70 + rnd(i + f * 7) * 75,
      y = 20 + rnd(i * 3 + f * 5) * 96;
    if (i % 4) dot(x, y, K.gold);
    else plus(x, y, K.gold, K.white);
  }
}
export function edge({ lean = 0, grip = 1, face = "edge", curl = 0, bob = 0 } = {}): void {
  clipAt(102);
  const warp: Shift = (x, y) => (y < 34 && x > 84 ? [0, curl] : x < 44 && y < 72 && y > 48 ? [0, curl ? 1 : 0] : [0, 0]);
  leg(88 + lean, 103 + bob, 84 + lean, 117, "boot_flat");
  put(face, lean, bob, { warp });
  if (grip > 0) put("grip", -3 + (grip === 2 ? 3 : 0), 0);
  clipAt();
}
