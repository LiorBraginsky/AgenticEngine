import { ASLEEP, type BodyName, EDGE_CUT, KNUCKLES, PARTS, type Sleeper, TYPING_HANDS } from "./data.js";
import type { Motion } from "./motion.js";
import { clamp, DEG, dome, Follower, type Map2, mix, type Pt, smooth, turn } from "./num.js";
import type { Warp } from "./puppet.js";

const MIDDLE: Pt = [915, 640];
const NECK: Pt = [1010, 935];
const TILT_C = Math.cos(19 * DEG);
const TILT_S = Math.sin(19 * DEG);
const EYES: Pt = [978, 713];
const YAW = 30 * DEG;
const PITCH = 22 * DEG;
const FAR = 2600;
const MAX_JUMP_S = 0.2;
const STIFF_FEET = 1e-6;

export const toHead: Map2 = (x, y) => {
  const dx = x - MIDDLE[0], dy = y - MIDDLE[1];
  return [dx * TILT_C - dy * TILT_S, dx * TILT_S + dy * TILT_C];
};
const fromHead: Map2 = (u, v) => [MIDDLE[0] + u * TILT_C + v * TILT_S, MIDDLE[1] - u * TILT_S + v * TILT_C];
export type Head = (u: number, v: number, z: number) => Pt;

const big = (b: BodyName): boolean => b === "work" || b === "doze";

export class Shape {
  readonly strands = [new Follower(95, 7), new Follower(105, 7.5), new Follower(130, 5.5), new Follower(300, 16)] as const;
  readonly tail = new Follower(60, 6);
  head: Head = (u, v) => fromHead(u, v);
  whole: Pt = [0, 0];
  private own: readonly [x: number, y: number, roll: number] = [0, 0, 0];
  private last: readonly [x: number, y: number, roll: number] = [0, 0, 0];
  private lastBody: BodyName | undefined;

  constructor(private readonly m: Motion) {}

  get sleeper(): Sleeper {
    return ASLEEP[this.m.n.left === 1 ? "left" : "right"];
  }

  private readonly ground: Map2 = (x, y) => {
    const { p } = this.m;
    const a = 960 + (x - 960) * p.sx, b = 2030 + (y - 2030) * p.sy - p.lift;
    return Math.abs(p.lean) > STIFF_FEET ? turn(a, b, 960, 1700 - p.lift, p.lean) : [a, b];
  };

  private warped(w: Warp | undefined, x: number, y: number): Pt {
    if (w === undefined) return [x, y];
    let sx = 0, sy = 0, sum = 0;
    for (let i = 0; i < w.from.length; i++) {
      const a = w.from[i]!, b = w.to[i]!, k = 1 / ((x - a[0]) ** 2 + (y - a[1]) ** 2 + 900);
      sum += k;
      sx += k * (b[0] - a[0]);
      sy += k * (b[1] - a[1]);
    }
    return [x + (sx / sum) * w.amount, y + (sy / sum) * w.amount];
  }

  standing(body: BodyName, warp: Warp | undefined): Map2 {
    const { p, n } = this.m, swing = Math.sin(n.t * 2.2 - 0.6) * 0.035, twist = Math.sin(p.bodyYaw * YAW), stand = body === "stand";
    return (x0, y0) => {
      const [x, y] = this.warped(warp, x0, y0);
      const top = 1 - smooth(1500, 1930, y);
      let X = x + (dome(x, y, 890, 1300, 420, 620, 120) * twist + p.bodyYaw * 8) * top, Y = y;
      if (stand) {
        const arm = 1 - smooth(1390, 1470, y), left = smooth(790, 590, x) * arm, right = smooth(1120, 1330, x) * arm;
        if (left > 0) [X, Y] = turn(X, Y, 770, 1170, (p.armL + swing) * left);
        if (right > 0) [X, Y] = turn(X, Y, 1160, 1190, (p.armR - swing) * right);
      }
      Y -= p.breath * 7 * (1 - smooth(1150, 1560, y));
      X += (x - 900) * 0.006 * p.breath * (1 - smooth(1100, 1500, y)) * smooth(1000, 1150, y);
      if (p.stepping > 0 && y > 1540) {
        const w = smooth(1540, 1840, y) * p.stepping, phase = p.stepPhase + (x < 980 ? 0 : Math.PI);
        Y -= Math.max(0, Math.sin(phase)) * 70 * w;
        X -= Math.cos(phase) * 75 * w * p.stepWay;
      }
      if (p.crouch > 0) {
        const low = clamp((y - 1560) / 390);
        Y += p.crouch * (1 - low);
        X += y > 1560 ? Math.sign(x - 900) * Math.sin(Math.PI * low) * p.crouch * 0.28 : (x - 900) * p.crouch * 0.0005;
      }
      const q = this.ground(X, Y);
      if (body !== "edge") return q;
      return n.side < 0 ? [1022 - (q[0] - EDGE_CUT), q[1]] : [q[0] - EDGE_CUT + 1038, q[1]];
    };
  }

  front(body: BodyName, warp: Warp | undefined): Map2 {
    const { p } = this.m, { elbow, cut } = PARTS[body], under = this.standing(body, warp);
    if (elbow === undefined || cut === undefined) return under;
    return (x, y) => under(...turn(x, y, elbow[0], elbow[1], p.arm * smooth(cut[0], cut[1], y)));
  }

  seated(from = 0, to = 0, amount = 0): Map2 {
    const { p, yaw } = this.m, twist = Math.sin(yaw.value * 0.25 * YAW), a = TYPING_HANDS[from]!, b = TYPING_HANDS[to]!;
    return (x, y) => {
      const up = 1 - smooth(1250, 1440, y);
      let X = x + dome(x, y, 1060, 1350, 420, 420, 70) * twist * up, Y = y - p.breath * 6 * up;
      const k = amount * smooth(1600, 1545, y);
      if (k > 0) {
        for (const i of [0, 1] as const) {
          const g = Math.exp(-((x - a[i][0]) ** 2 + (y - a[i][1]) ** 2) / 14000) * k;
          X += (b[i][0] - a[i][0]) * g;
          Y += (b[i][1] - a[i][1]) * g;
        }
      }
      return this.ground(X, Y);
    };
  }

  finger(side: 0 | 1, i: number): Map2 {
    const lift = clamp((this.m.hands[side].lift[i]! - 0.16) * 1.1, -0.06, 1), knuckle = KNUCKLES[side][i]![1], under = this.seated();
    return (x, y) => {
      const d = Math.max(0, y - knuckle);
      return under(x + (side ? 1 : -1) * d * 0.06 * lift, y - d * 0.44 * lift);
    };
  }

  deck(): Map2 {
    return (x, y) => this.ground(x, y + this.m.p.laptopY);
  }

  lid(): Map2 {
    const angle = (this.m.open.value * Math.PI) / 2, s = Math.sin(angle), c = Math.cos(angle), det = 270 * -252 - 52 * -104;
    return (x, y) => {
      const dx = x - 548, dy = y - 1604, a = (dx * -252 - dy * -104) / det, b = (270 * dy - 52 * dx) / det;
      return this.ground(548 + a * 270 + b * (318 * c - 104 * s), 1604 + a * 52 - b * (252 * s + 62 * c) + this.m.p.laptopY);
    };
  }

  sleeping(): Map2 {
    const { p, n } = this.m, { t } = n, { ears, middle, neck, way } = this.sleeper, breath = Math.sin(t * 1.3);
    const pulls = [n.earL, n.earR].map((e) => e * 16 * Math.sin(t * 38));
    const nod = -way * 0.26 * p.nod + 0.014 * way * Math.sin(t * 1.3 - 0.5);
    return (x, y) => {
      const w = smooth(1230, 1060, y);
      let X = x, Y = y - breath * 6 * smooth(1560, 1250, y);
      ears.forEach((e, i) => {
        const g = Math.exp(-((x - e[0]) ** 2 + (y - e[1]) ** 2) / 9000) * pulls[i]!;
        X += g;
        Y += g * 0.5;
      });
      const wave = Math.sin(t * 1.5 + x * 0.008 + y * 0.005) * 9 * clamp((Math.hypot(x - middle[0], (y - middle[1]) * 1.05) - 330) / 330) * smooth(1180, 1000, y);
      const q = turn(X + wave, Y + wave * 0.4, neck[0], neck[1], nod * w);
      return this.ground(q[0], q[1] - p.nod * 24 * w);
    };
  }

  covering(): Map2 {
    const { p, n } = this.m, { t } = n, still = n.mute ** 3, sway = (this.strands[2].x * 0.0011 + 0.03 * Math.sin(t * 2.1)) * still;
    return (x, y) => {
      const h = smooth(1060, 840, y), wave = Math.sin(t * 1.9 + x * 0.008 + y * 0.005) * 9 * still
        * smooth(330, 620, Math.hypot(x - 1000, (y - 560) * 1.05)) * smooth(960, 800, y)
        * (1 - smooth(300, 0, Math.hypot(x - 819, y - 720))) * (1 - smooth(300, 0, Math.hypot(x - 1400, y - 740)));
      const X = x + wave, Y = y - p.breath * 6 * smooth(1560, 1250, y) + wave * 0.4, curl = sway * clamp((230 - y) / 200);
      const q = turn(1134 + (X - 1134) * Math.cos(curl) + (245 - Y) * Math.sin(curl), Y, 1081, 930, (p.muteShake - 0.055 * p.muteTurn) * h);
      return this.ground(q[0] - p.muteTurn * 10 * h, q[1] + p.muteTurn * 5 * h);
    };
  }

  tailAt([rx, ry]: Pt, [ax, ay]: Pt, mirrored: boolean): Map2 {
    const { p, n } = this.m, { t } = n, pull = this.tail.x * 0.0012 - this.tail.y * 0.0014;
    return (x, y) => {
      const dx = x - rx, dy = y - ry, d = Math.hypot(dx, dy) / 560;
      const a = 0.13 * Math.sin(t * 1.7 - d * 1.9) * d + 0.1 * Math.sin(t * 2.9 - d * 3.4) * d * d + pull * d, c = Math.cos(a), s = Math.sin(a);
      return [ax + (mirrored ? -1 : 1) * (dx * c * p.sx - dy * s), ay + dx * s + dy * c * p.sy];
    };
  }

  tailRoot(): Pt {
    const { p } = this.m, at = PARTS[p.body].tailRoot;
    return p.seated ? this.seated()(...at) : this.standing(p.body, p.warp)(...at);
  }

  private anchor(): readonly [x: number, y: number, roll: number] {
    const { p, n, pitch, roll } = this.m, { body, glide } = p;
    const mirrored = body === "edge" && n.side < 0, lying = body === "doze" && n.left === 1;
    let eyes = PARTS[body].eyes, tilt = PARTS[body].roll ?? 0;
    if (glide !== undefined) {
      const a = PARTS[glide.from], b = PARTS[glide.to], from = a.eyes ?? EYES, to = b.eyes ?? EYES;
      eyes = [mix(from[0], to[0], glide.amount), mix(from[1], to[1], glide.amount)];
      tilt = mix(a.roll ?? 0, b.roll ?? 0, glide.amount);
    }
    if (lying) {
      eyes = [1352, 918];
      tilt = 0.1;
    }
    if (mirrored) tilt = -tilt;
    let x: number, y: number;
    if (eyes === undefined) {
      const at = p.seated ? this.seated()(1040, 1150) : this.standing(body, p.warp)(1000, 1000);
      x = at[0] - (p.seated ? 1014 : 1000);
      y = at[1] - (p.seated ? 978 : 1000);
    } else {
      const q = this.standing(body, glide === undefined ? p.warp : undefined)(eyes[0], 1000), at = lying ? 2060 - q[0] : q[0];
      const look = turn(...EYES, ...NECK, tilt);
      x = at - look[0];
      y = q[1] - 1000 + eyes[1] - look[1];
    }
    if (mirrored) x -= 64;
    if (body === "edge") x -= n.side * p.peek * 0.75;
    const nod = pitch.value * PITCH;
    return [x, y + Math.max(0, nod) * 20 + (p.seated ? Math.max(0, -nod) * 150 : 0), roll.value + tilt + p.lean * 0.6];
  }

  step(dt: number): void {
    const { p, yaw, pitch } = this.m, at = this.anchor(), before = this.lastBody;
    if (before !== undefined && before !== p.body && p.glide === undefined) {
      const gap = [this.last[0] - at[0], this.last[1] - at[1], this.last[2] - at[2]] as const;
      if (big(p.body) || big(before)) {
        this.whole = [gap[0], gap[1]];
        this.own = [0, 0, gap[2]];
      } else this.own = gap;
    }
    this.lastBody = p.body;
    const fade = Math.exp(-dt * 20), slow = Math.exp(-dt * 13);
    this.own = [this.own[0] * fade, this.own[1] * fade, this.own[2] * fade];
    this.whole = [this.whole[0] * slow, this.whole[1] * slow];
    const x = at[0] + this.own[0], y = at[1] + this.own[1], roll = at[2] + this.own[2];
    this.last = [x + this.whole[0], y + this.whole[1], roll];

    const a = yaw.value * YAW, b = pitch.value * PITCH;
    const cy = Math.cos(a), sy = Math.sin(a), cp = Math.cos(b), sp = Math.sin(b), cr = Math.cos(roll), sr = Math.sin(roll);
    const wide = 1 + (p.sx - 1) * 0.5, tall = 1 + (p.sy - 1) * 0.6;
    this.head = (u, v, z) => {
      const x1 = u * cy + z * sy, z1 = z * cy - u * sy, v0 = v - 120, y1 = v0 * cp + z1 * sp + 120, z2 = z1 * cp - v0 * sp, k = (1 - z / FAR) / (1 - z2 / FAR);
      const q = fromHead(x1 * k, y1 * k), dx = (q[0] - NECK[0]) * wide, dy = (q[1] - NECK[1]) * tall;
      return [NECK[0] + dx * cr - dy * sr + x, NECK[1] + dx * sr + dy * cr + y];
    };
    const moved = (q: Pt): Pt => [q[0] + this.whole[0], q[1] + this.whole[1]];
    const drag = this.m.drag.value * 900 * dt;
    const holds: readonly Pt[] = [this.head(-330, 200, 0), this.head(330, 200, 0), this.head(0, -560, 0), this.head(0, -300, 0)];
    this.strands.forEach((s, i) => {
      const q = moved(holds[i]!);
      if (dt > MAX_JUMP_S) s.rest(q);
      else s.step(q, dt);
      s.x = clamp(s.x - drag, -150, 150);
    });
    this.tail.step(this.tailRoot(), dt);
    this.tail.x = clamp(this.tail.x - drag, -150, 150);
  }

  rest(): void {
    this.own = [0, 0, 0];
    this.whole = [0, 0];
    this.lastBody = undefined;
    for (const s of this.strands) s.px = NaN;
    this.tail.px = NaN;
    this.step(0);
  }
}
