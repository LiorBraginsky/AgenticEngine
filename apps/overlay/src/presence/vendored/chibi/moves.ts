import { ARMS, type BodyName, KEYS, pathOf } from "./data.js";
import { clamp, mix, smooth } from "./num.js";
import { Puppet } from "./puppet.js";

export class Moves extends Puppet {
  protected glideAlong(from: BodyName, to: BodyName, s: number, fixed?: number): boolean {
    const { p, n } = this;
    const path = pathOf(from, to), last = path.length - 1;
    const ways = path.slice(1).map((b, i) => {
      const x = ARMS[path[i]!]!, y = ARMS[b]!;
      return Math.max(170, Math.hypot(x[1][0] - y[1][0], x[1][1] - y[1][1]), Math.hypot(x[3][0] - y[3][0], x[3][1] - y[3][1]));
    });
    const sum = ways.reduce((a, b) => a + b, 0), time = fixed ?? clamp(0.2 + sum * 0.00034, 0.4, 0.72);
    const u = clamp(s / time), amount = smooth(0, 1, u);
    let left = mix(u, amount, 0.75) * sum, i = 0;
    while (i < last - 1 && left > ways[i]!) left -= ways[i++]!;
    const f = clamp(left / ways[i]!), a = path[i]!, b = path[i + 1]!, ka = KEYS.get(a)!, kb = KEYS.get(b)!;
    const warpA = { from: ka, to: kb, amount: f }, warpB = { from: kb, to: ka, amount: 1 - f };
    p.glide = { a, b, from, to, amount, fade: smooth(0.43, 0.57, f), warpA, warpB };
    p.body = f < 0.5 ? a : b;
    p.warp = f < 0.5 ? warpA : warpB;
    const swing = Math.sin(Math.PI * clamp(u * 1.1));
    p.crouch = 20 * Math.max(0, swing);
    p.lean = 0.03 * Math.sin(u * Math.PI * 2);
    this.pitch.target = 0.22 * swing;
    this.gazeY.target = 0.2 * swing;
    this.wide.target = 1;
    this.mouth.target = 0.5;
    if (to === "mute" && u > 0.25) this.turnAway();
    if (fixed === undefined) {
      if (s > time * 0.25 && this.once(1)) n.blinkAt = n.t;
      if (u > 0.7 && this.once(2)) n.earR = 1;
    }
    return s >= time;
  }

  protected rush(s: number, from: BodyName, to: BodyName): void {
    const { p, n } = this, way = n.moveWay, entering = to === "edge", first = from === "edge" ? "pockets" : from;
    const begin = 0.1, end = 0.56, r = (): number => this.random();
    if (s > 0.12) n.at = n.movePlace;
    if (entering) n.side = Math.sign(n.movePlace);
    if ((from === "edge" && s < 0.05) || (entering && s > 0.55)) p.body = "edge";
    else if (first !== "pockets" && s < 0.3) this.glideAlong(first, "pockets", s, 0.3);
    else p.body = "pockets";
    const run = smooth(0.04, begin, s) * (1 - smooth(end - 0.1, end, s));
    p.stepping = run;
    p.stepPhase = (s - 0.04) * 2 * Math.PI * 6.2;
    p.stepWay = way;
    if (p.body !== "edge") {
      p.lean = way * (0.17 * run - 0.07 * Math.exp(-(((s - end - 0.04) / 0.06) ** 2)));
      p.lift = Math.abs(Math.sin(p.stepPhase)) * 12 * run;
    }
    [0.1, 0.24, 0.4].forEach((when, k) => {
      if (s <= when || !this.once(1 << k)) return;
      for (let i = 0; i < 2; i++) {
        this.sparks.push({
          kind: "puff", x: 960 - way * (150 + r() * 90), y: 1995 + r() * 20, vx: -way * (150 + r() * 160), vy: 20 + r() * 50,
          size: 24 + r() * 18, width: 0, born: n.t, life: 0.38,
        });
      }
    });
    if (s > 0.13 && this.once(8)) {
      for (let i = 0; i < 5; i++) {
        this.sparks.push({
          kind: "dash", x: 960 - way * (160 + r() * 260), y: 760 + i * 220 + r() * 80, vx: 0, vy: 0, size: (260 + r() * 220) * way, width: 12, born: n.t, life: 0.28,
        });
      }
    }
    this.yaw.target = way * 0.3;
    this.gazeX.target = way;
    this.gazeY.target = this.pitch.target = 0;
    this.wide.target = 1.1;
    this.mouth.target = 0.9;
    if (s > end + 0.14) {
      n.at = n.movePlace;
      this.finish();
    }
  }

  protected hop(s: number, from: BodyName, to: BodyName): void {
    const { p } = this, up = 0.13, down = 0.44;
    if (s < 0.27) p.body = from === "doze" ? "doze" : s > 0.12 ? "stand" : from;
    else p.body = to === "pockets" && s < down + 0.02 ? "stand" : to;
    const dip = smooth(0, 0.09, s) * (1 - smooth(0.11, 0.17, s));
    p.crouch = from === "doze" ? 0 : 101.76 * dip;
    p.sy = 1 - 0.05 * dip;
    if (s > up && s < down) {
      const u = (s - up) / (down - up);
      p.lift = 744 * u * (1 - u);
      p.sy = 1 + 0.1102 * Math.sin(Math.PI * clamp(u * 1.4));
      p.sx = 1 / p.sy;
      if (p.body === "stand") {
        p.armL = -0.8;
        p.armR = 0.8;
      }
    }
    if (s > up && this.once(1)) this.puffs(5, 0.55);
    if (s > down) {
      const u = s - down, k = Math.exp(-u * 9) * Math.cos(u * 23) * 0.81;
      p.sy = 1 - 0.13 * k;
      p.sx = 1 + 0.09 * k;
      if (this.once(2)) {
        this.puffs(7, 0.75);
        this.twitch();
      }
    }
    this.pitch.target = this.gazeY.target = s < up ? 0.35 : s < down ? -0.35 : 0;
    this.wide.target = 1.12;
    this.mouth.target = 0.9;
    if (s > down + 0.34) this.finish();
  }

  protected sitDown(s: number, from: BodyName): void {
    const { p, n } = this, up = 0.3, down = 0.68, landed = 0.98;
    p.crouch = 170 * smooth(0, 0.17, s) * (1 - smooth(0.24, 0.33, s));
    p.armL = 0.5 * smooth(0, 0.16, s) - 1.15 * smooth(0.2, 0.34, s);
    p.armR = -p.armL;
    if (s < 0.2) {
      this.pitch.target = 0.55;
      this.gazeY.target = 0.8;
    } else if (s < down) this.pitch.target = -0.5;
    if (s > up && s < down) {
      const u = (s - up) / (down - up);
      p.lift = 1320 * u * (1 - u) * mix(1, 0.85, u);
      p.sy = 1 + 0.13 * Math.sin(Math.PI * clamp(u * 1.6));
      p.sx = 1 / p.sy;
    }
    p.seated = s > 0.47;
    p.body = p.seated ? "work" : s > 0.18 ? "stand" : from;
    p.bodyYaw = p.seated ? smooth(0.47, 0.62, s) - 1 : smooth(0.3, 0.47, s);
    if (s > up && this.once(1)) this.puffs(6, 0.7);
    if (s > 0.43 && this.once(2)) {
      for (let i = 0; i < 7; i++) {
        this.sparks.push({
          kind: "line", x: 520 + i * 150 + this.random() * 40, y: 900 + this.random() * 500, vx: 0, vy: 0, size: 420 + this.random() * 260, width: 16,
          born: n.t, life: 0.26,
        });
      }
    }
    if (s > down) {
      const u = s - down, k = Math.exp(-u * 7.5) * Math.cos(u * 21);
      p.sy = 1 - 0.19 * k;
      p.sx = 1 + 0.13 * k;
      if (this.once(4)) {
        this.puffs(11, 1);
        this.twitch();
      }
    }
    p.laptop = s > 0.72;
    if (p.laptop && s < landed) {
      p.laptopY = -430 * (1 - ((s - 0.72) / (landed - 0.72)) ** 2);
      this.gazeY.target = -1;
      this.pitch.target = -0.55;
      this.mouth.target = 0.5;
    } else if (s >= landed) {
      const u = s - landed;
      p.laptopY = -46 * Math.abs(Math.sin(u * 13)) * Math.exp(-u * 9);
      this.gazeY.target = 0.6;
      this.pitch.target = 0.62;
      if (u < 0.4) p.sy *= 1 - 0.06 * Math.exp(-u * 9) * Math.cos(u * 24);
    }
    this.hands.forEach((h, i) => {
      h.upGoal = s < landed - 0.03 ? 1.5 : s < 1.34 ? 1 : 0;
      h.xGoal = (i ? 1 : -1) * (s < landed ? 26 : s < 1.34 ? 12 : 0);
      if (s > 1.05 && s < 1.85) h.wiggleTill = n.t + 0.05;
    });
    if (s > 1.2) this.open.target = this.glow.target = 1;
    if (s > 1.3) {
      this.hands[0].upGoal = 0;
      this.hands[1].upGoal = 1;
    }
    if (s > 1.5) this.mouth.target = 0;
    if (s > 1.95) {
      this.finish();
      n.tapNext = n.t + 0.05;
      n.tapsLeft = 14;
      n.bursts = 0;
      for (const h of this.hands) h.upGoal = h.wiggleTill = 0;
    }
  }

  protected standUp(s: number, to: BodyName): void {
    const { p } = this, up = 0.38, down = 0.82;
    this.open.target = this.glow.target = 0;
    for (const h of this.hands) h.upGoal = 0.9;
    p.seated = s < 0.62;
    p.body = p.seated ? "work" : to;
    p.laptop = s < 0.42;
    p.laptopY = -2100 * clamp((s - 0.1) / 0.3) ** 1.6;
    if (s > 0.2 && s < up) {
      const k = smooth(0.2, 0.3, s) * (1 - smooth(0.33, up, s));
      p.sy = 1 - 0.17 * k;
      p.sx = 1 + 0.1 * k;
    }
    if (s > up && s < down) {
      const u = (s - up) / (down - up);
      p.lift = 1200 * u * (1 - u);
      p.sy = 1 + 0.1 * Math.sin(Math.PI * u);
      p.sx = 1 / p.sy;
      p.armL = -0.8 * (1 - u * 0.3);
      p.armR = -p.armL;
    }
    if (s > up && this.once(1)) this.puffs(6, 0.7);
    if (s > down) {
      const u = s - down, k = Math.exp(-u * 7) * Math.cos(u * 17);
      p.crouch = Math.max(0, 150 * k);
      p.sy = 1 - 0.05 * k;
      p.armL = -0.56 * k;
      p.armR = 0.56 * k;
      if (this.once(2)) {
        this.puffs(9, 0.9);
        this.twitch();
      }
    }
    this.mouth.target = s > 0.3 ? 1 : 0;
    this.pitch.target = s < up ? 0.3 : 0;
    if (s > 1.12) this.finish();
  }

  protected turnAway(): void {
    this.wide.target = 0.72;
    this.mouth.target = this.gazeY.target = 0;
    this.gazeX.target = 0.75;
    this.brow.target = -0.3;
    this.yaw.target = 0.4;
    this.pitch.target = 0.05;
    this.roll.target = 0.22;
  }
}
