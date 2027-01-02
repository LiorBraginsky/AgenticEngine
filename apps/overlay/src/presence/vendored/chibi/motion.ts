import { BODIES, type BodyName, FINGERTIPS, type State, TYPING } from "./data.js";
import { Moves } from "./moves.js";
import { clamp, ease, mix, type Pt, smooth } from "./num.js";
import { freshPose, type Hand, MOVES } from "./puppet.js";
import type { Place } from "./types.js";

export const MAX_STEP_S = 1 / 30;
const SETTLE_STEPS = 90;
const VERSION = 20270101;
const GAZE_S = 2.5;
const SILENCE_S = 3;
const NAP_EVERY_S = 46;
const NAP_AFTER_S = 28;
const ASIDE = 700;
const TAP_EVERY_S = 0.105;
const COVER_S = 0.74;
const UNCOVER_S = 0.62;
const UNCOVERED = 0.3;
const COVER_FROM = 0.45;
const LOUD_ENOUGH = 0.01;

const WANTED: Readonly<Record<State, BodyName>> = { idle: "pockets", listening: "listen", thinking: "think", speaking: "speak", working: "work" };

type Numbers = Record<string, number>;

export class Motion extends Moves {
  private muted = false;
  private near = false;
  private sleepSide = 0;
  private gaze: Pt | undefined;
  private gazeTill = 0;
  private loud = 0;
  private loudTill = -9;
  private level = 0;

  constructor(public state: State, private place: Place) {
    super();
  }

  setState(state: State): void {
    this.state = state;
    this.n.calm = 0;
    this.sleepSide = 0;
  }
  setMuted(on: boolean): void {
    this.muted = on;
    this.n.calm = 0;
  }
  setPlace(place: Place): void {
    this.place = place;
    this.sleepSide = 0;
    this.n.calm = 0;
  }
  sleep(side: number): void {
    this.sleepSide = side;
    this.n.calm = 0;
  }
  setPeek(on: boolean): void {
    this.near = on;
  }
  setLevel(level: number): void {
    this.loud = clamp(Number.isFinite(level) ? level : 0);
    if (this.loud > LOUD_ENOUGH) this.loudTill = this.n.t + SILENCE_S;
  }
  setVelocity(x: number): void {
    this.drag.target = clamp(Number.isFinite(x) ? x : 0, -1, 1);
  }
  setGaze(x: number, y: number): void {
    this.gaze = [clamp(x, -1, 1), clamp(y, -1, 1)];
    this.gazeTill = this.n.t + GAZE_S;
  }
  doze(): void {
    if (this.state === "idle") this.n.calm = NAP_AFTER_S;
  }

  get calm(): boolean {
    return !this.busy && this.body !== "work" && this.body !== "speak" && this.sparks.length === 0 && Math.abs(this.drag.value) < 0.01;
  }
  private get sidePlace(): number {
    return this.place === "left" ? -1 : this.place === "right" ? 1 : 0;
  }
  private get aside(): number {
    return this.sleepSide === 0 ? -ASIDE * this.sidePlace : 0;
  }
  private get asleep(): boolean {
    return this.state === "idle" && !this.muted && (this.sleepSide !== 0 || (this.place === "free" && this.n.calm % NAP_EVERY_S >= NAP_AFTER_S));
  }
  private get wanted(): BodyName {
    if (this.asleep) return "doze";
    if (this.muted && (this.state === "idle" || this.state === "listening")) return "mute";
    return this.state === "idle" && this.place !== "free" ? "edge" : WANTED[this.state];
  }
  private get spot(): number {
    return this.sleepSide !== 0 ? this.sleepSide * 0.5 : this.sidePlace;
  }

  private route(dt: number): void {
    const { n, body } = this;
    n.calm = this.state === "idle" && this.sleepSide === 0 && !this.muted && this.place === "free" && this.gaze === undefined ? n.calm + dt : 0;
    if (this.busy) return;
    const want = this.wanted, to = this.spot;
    if (want === body && to === n.at) return;
    if (n.mute > UNCOVERED) return;
    if (body === "work") {
      if (want === "work") n.at = to;
      else this.start("stand", "stand");
    } else if (body === "doze") this.start("hop", "pockets");
    else if (to !== n.at) this.start("rush", want === "edge" ? "edge" : "pockets", Math.sign(to - n.at), to);
    else if (want === "edge") this.start("rush", "edge", Math.sign(to), to);
    else if (body === "edge") this.start("rush", "pockets", -Math.sign(to), to);
    else if (want === "work") {
      this.start("sit", "work");
      this.glow.target = 0;
      this.open.target = 0;
      this.open.rest();
    } else if (want === "doze") {
      n.left = n.at < 0 ? 1 : 0;
      this.start("hop", "doze");
    } else this.start("glide", want);
  }

  private look(head: number, eyes: number): void {
    const [x, y] = this.gaze ?? [this.n.lookX, this.n.lookY];
    this.yaw.target = x * head;
    this.pitch.target = y * head;
    this.gazeX.target = clamp(x * eyes, -1, 1);
    this.gazeY.target = clamp(y * eyes, -1, 1);
  }

  private act(dt: number, body: BodyName): void {
    const { p, n } = this, { t } = n, sin = Math.sin, r = (): number => this.random();
    if (t > n.nextLook) {
      n.nextLook = t + 1.5 + r() * 2;
      const ahead = r() < 0.35;
      n.lookX = ahead ? 0 : (r() - 0.5) * 1.8;
      n.lookY = ahead ? 0 : (r() - 0.5) * 1.1;
    }
    this.wide.target = this.mouth.target = 1;
    this.talk.target = 0;
    this.brow.target = 0.15;
    this.look(0.2, 1);
    this.roll.target = 0.022 * sin(t * 0.9);
    if (body === "stand" || body === "pockets") {
      this.brow.target = 0.15 - this.gazeY.target * 0.35;
      p.bodyYaw = this.yaw.value * 0.5;
      p.lean = 0.006 * sin(t * 0.7);
    } else if (body === "listen") {
      this.look(0.15, 0.45);
      this.wide.target = 1.55 + 0.15 * this.level;
      this.brow.target = 0.9;
      this.mouth.target = 0;
      const beat = t % 4.2, nod = beat < 0.9 ? sin((beat / 0.9) * Math.PI * 4) * 0.5 * (1 - beat / 0.9) : 0;
      this.pitch.target += 0.05 + nod * 0.5;
      this.roll.target = 0.05 * sin(t * 0.8);
      p.arm = 0.045 * sin(t * 2.1) + (beat > 2.2 && beat < 2.8 ? 0.05 * sin((beat - 2.2) * 31) : 0) + 0.07 * this.level;
      p.lean = 0.012 * sin(t * 0.8) + 0.03 * this.level;
      if (r() < dt * (0.9 + 4 * this.level)) n.earR = 1;
    } else if (body === "think") {
      const up = t % 7 < 5.04, beat = t % 2.6;
      this.yaw.target = up ? 0.12 : -0.12;
      this.pitch.target = up ? -0.16 : 0.05;
      this.roll.target = up ? 0.05 : -0.04;
      this.gazeX.target = up ? 0.55 + 0.2 * sin(t * 1.3) : -0.5;
      this.gazeY.target = up ? -0.95 : -0.3;
      this.brow.target = up ? -0.5 : 0.1;
      this.wide.target = up ? 0.98 : 0.72;
      p.pout = true;
      p.arm = beat < 1.2 ? -0.035 * Math.abs(sin(beat * Math.PI * 2.5)) : 0;
      p.lean = 0.012 * sin(t * 0.9);
      p.dots = true;
    } else if (body === "speak") this.speak(t);
    else if (body === "mute") {
      this.turnAway();
    } else if (body === "edge") {
      this.brow.target = 0.5;
      n.peek = mix(n.peek, this.near ? 1 : sin(t * 0.55) > 0.6 ? 0.55 : 0, ease(7, dt));
      this.wide.target = 1 + 0.2 * n.peek;
      p.peek = 90 * n.peek;
      this.roll.target = -n.side * 0.05 * n.peek + 0.02 * sin(t);
    } else if (body === "doze") {
      this.wide.target = this.mouth.target = this.yaw.target = this.roll.target = 0;
      this.brow.target = 0.2;
      this.pitch.target = 0.5;
      p.sy = 1 + 0.006 * sin(t * 1.3);
    }
    const since = t - n.arrived;
    if (since < 0.7) p.arm += 0.11 * Math.exp(-since * 7) * sin(since * 17);
  }

  private speak(t: number): void {
    const { p, n } = this, sin = Math.sin;
    if (t > n.speakTo || n.speakTo > t + 4) {
      n.speakFrom = t + 0.22;
      n.speakTo = n.speakFrom + 1.1 + this.random() * 1.5;
      n.accentNext = t + 0.3;
    }
    let loud = t > n.speakFrom ? 0.22 + 0.78 * Math.abs(sin(t * 10.5 + sin(t * 3.7) * 1.6)) ** 0.8 * (0.55 + 0.45 * sin(t * 2.3 + 1)) : 0;
    if (t < this.loudTill) loud = this.loud;
    this.talk.target = loud;
    p.talking = loud > 0.05;
    this.look(0.12, 0.35);
    this.wide.target = 1.08;
    this.mouth.target = 0.9;
    if (t > n.accentNext) {
      n.accentNext = t + 0.55 + this.random() * 0.7;
      n.accentAt = t;
    }
    const since = t - n.accentAt, beat = Math.exp(-since * 6) * sin(Math.min(since * 16, Math.PI * 3));
    p.arm = -0.05 + 0.03 * sin(t * 2) + 0.2 * beat;
    this.brow.target = 0.1 + 1.1 * Math.exp(-since * 5);
    this.pitch.target += 0.2 * beat;
    this.roll.target = 0.07 * sin(t * 1.9);
    p.sy = 1 + 0.014 * beat;
    p.sx = 1 - 0.01 * beat;
    p.lean = 0.02 * sin(t * 1.9);
  }

  private work(): void {
    const { n } = this, { t } = n, r = (): number => this.random();
    this.type(t);
    if (t > n.nextLook) {
      n.nextLook = t + 4 + r() * 4;
      if (r() < 0.45) this.glance((r() - 0.4) * 0.5, 1.3, 1);
    }
    const up = t < n.glanceTill, nod = n.tapsLeft > 0 ? Math.sin(t * 9) * 0.03 : 0;
    this.yaw.target = up ? n.glanceYaw * 0.5 : -0.1 + 0.08 * Math.sin(t * 0.53);
    this.pitch.target = (up ? 0.1 : 0.55) + nod;
    this.wide.target = up ? 1.06 : 1;
    this.roll.target = (up ? -0.05 : 0.07) + 0.035 * Math.sin(t * 0.8);
    this.gazeX.target = up ? 0.2 : 0.25 * Math.sin(t * 3.1) - 0.15;
    this.gazeY.target = up ? -0.1 : 0.55;
    this.brow.target = up ? 0.8 : -0.45;
    this.mouth.target = up ? 0.55 : 0;
  }
  private glance(yaw: number, seconds: number, up: number): void {
    this.n.glanceYaw = yaw;
    this.n.glanceTill = this.n.t + seconds;
    this.n.glanceUp = up;
  }

  private tap(h: Hand, finger: number, power = 1): void {
    h.tapAt[finger] = this.n.t + 0.07;
    h.power[finger] = power;
    h.hit[finger] = 0;
  }
  private type(t: number): void {
    const { n } = this, [left, right] = this.hands, r = (): number => this.random();
    if (t > n.tapNext) {
      if (n.tapsLeft > 0) {
        n.tapsLeft--;
        n.tapHand = r() < 0.78 ? 1 - n.tapHand : n.tapHand;
        const h = this.hands[n.tapHand]!;
        let finger = Math.floor(r() * 4);
        if (finger === h.lastFinger) finger = (finger + 1 + Math.floor(r() * 2)) % 4;
        h.lastFinger = finger;
        this.tap(h, finger);
        n.tapNext = t + TAP_EVERY_S * (0.75 + r() * 0.6) + (r() < 0.16 ? 0.09 : 0);
        if (n.tapsLeft === 0) n.tapNext = t + 0.16;
      } else {
        n.bursts++;
        if (n.bursts % 3 === 2) {
          right.upGoal = 1;
          right.slamAt = t + 0.3;
          n.tapNext = t + 0.62;
          n.tapsLeft = 6 + Math.floor(r() * 8);
        } else if (n.bursts % 4 === 3) {
          left.wiggleTill = t + 1.15;
          left.upGoal = 1;
          left.downAt = t + 0.95;
          n.tapNext = t + 1.3;
          n.tapsLeft = 10 + Math.floor(r() * 8);
          this.glance(0.05, 1.5, 0);
          n.tongue = 0;
        } else {
          this.hands[Math.floor(r() * 2)]!.wiggleTill = t + 0.42;
          n.tapNext = t + 0.35 + r() * 0.35;
          n.tapsLeft = 8 + Math.floor(r() * 9);
          n.tongue = r() < 0.6 ? 1 : 0;
        }
        left.xGoal = 2 + (r() - 0.5) * 24;
        right.xGoal = 6 + (r() - 0.5) * 34;
        right.yGoal = (r() - 0.5) * 8;
      }
    }
    for (const h of this.hands) {
      if (h.slamAt === 0 || t <= h.slamAt) continue;
      h.slamAt = h.upGoal = 0;
      for (let i = 0; i < 4; i++) this.tap(h, i, i === 1 || i === 2 ? 2 : 0.5);
    }
  }

  private moveHands(dt: number): void {
    const { t } = this.n;
    this.hands.forEach((h, side) => {
      const way = side ? 1 : -1;
      h.x = mix(h.x, h.xGoal, ease(11, dt));
      h.y = mix(h.y, h.yGoal, ease(11, dt));
      if (h.downAt !== 0 && t > h.downAt) h.downAt = h.upGoal = 0;
      h.up = mix(h.up, h.upGoal, ease(h.upGoal > h.up ? 13 : 38, dt));
      for (let i = 0; i < 4; i++) {
        let goal = t < h.wiggleTill ? 0.55 + 0.5 * Math.sin(t * 17 - i * 1.25 * way) : 0.16 + 0.07 * Math.sin(t * 2.1 + i * 1.3 + way);
        const at = h.tapAt[i]!;
        if (at > 0) {
          if (t < at) goal = 1.1;
          else if (t < at + 0.065) {
            goal = -0.1;
            if (h.hit[i] === 0) this.land(h, side, i);
          } else h.tapAt[i] = 0;
        }
        const now = h.lift[i]!;
        h.lift[i] = mix(now, goal, ease(goal < now ? 55 : 34, dt));
      }
    });
  }
  private land(h: Hand, side: number, finger: number): void {
    h.hit[finger] = 1;
    if (h.up >= 0.3 || h.power[finger]! <= 1) return;
    const [x, y] = FINGERTIPS[side]![finger]!;
    for (let k = 0; k < 5; k++) {
      this.sparks.push({
        kind: "spark", x: x + h.x + (this.random() - 0.5) * 30, y: y + h.y - 6, vx: (this.random() - 0.5) * 420, vy: -160 - this.random() * 330,
        size: 0, width: 0, born: this.n.t, life: 0.42,
      });
    }
  }

  private sleepOrWake(): void {
    const { p, n } = this, waking = this.busy && BODIES[n.moveFrom] === "doze";
    if (p.body !== "doze" || (this.busy && !waking)) {
      n.sleptAt = -1;
      return;
    }
    if (n.sleptAt < 0) n.sleptAt = n.t;
    const z = n.t - n.sleptAt, left = waking ? 1 - smooth(0, 0.24, n.t - n.moveAt) : 1;
    p.fall = smooth(0.08, 0.6, z) * left;
    p.drawn = smooth(0.5, 0.78, p.fall);
    p.nod = z < 0.56 ? 0 : -0.2 * Math.exp(-(z - 0.56) * 5) * Math.sin((z - 0.56) * 10);
    p.snore = z > 0.9;
  }

  private coverEars(dt: number): void {
    const { p, n } = this, { t } = n;
    const on = this.busy ? p.glide?.to === "mute" && p.glide.amount > COVER_FROM : this.body === "mute" && this.wanted === "mute" && this.spot === n.at;
    if (on && n.mute === 0) n.muteAt = t;
    n.mute = clamp(n.mute + (on ? dt / COVER_S : -dt / UNCOVER_S));
    p.mute = mix(n.mute, smooth(0, 1, n.mute), 0.7);
    const beat = Math.max(0, t - n.muteAt) % 6.4, eye = on && n.mute === 1 ? smooth(2.6, 2.72, beat) * (1 - smooth(4.1, 4.2, beat)) : 0;
    n.muteTurn = mix(n.muteTurn, eye, ease(11, dt));
    p.muteTurn = n.muteTurn * n.mute;
    p.muteEye = eye * (1 - smooth(3.35, 3.4, beat) * (1 - smooth(3.45, 3.5, beat)));
    p.muteShake = 0.028 * Math.sin(t * 6.2) * smooth(4.5, 4.9, beat) * (1 - smooth(5.7, 6.2, beat)) + 0.012 * Math.sin(t * 1.5) * n.mute ** 3;
  }

  private chooseHands(): void {
    const { p, n } = this;
    if (!p.seated) {
      n.hands = n.handsBefore = 0;
      n.handsAt = -9;
    } else {
      const now = !p.laptop || this.open.value < 0.985 ? 0 : this.hands[0].up > 0.5 ? 1 : this.hands[1].up > 0.5 ? 2 : TYPING.length - 1;
      if (now !== n.hands) {
        n.handsBefore = n.hands;
        n.handsAt = n.t;
        n.hands = now;
      }
    }
    p.hands = n.hands;
    p.handsBefore = n.handsBefore;
    p.handsMove = clamp((n.t - n.handsAt) / 0.13);
    p.handsFade = smooth(0.3, 0.7, p.handsMove);
  }

  step(dt: number): void {
    const { p, n } = this;
    n.t += dt;
    if (this.gaze !== undefined && n.t > this.gazeTill) this.gaze = undefined;
    this.level = mix(this.level, n.t < this.loudTill ? this.loud : 0, ease(14, dt));
    this.sparks = this.sparks.filter((f) => n.t - f.born < f.life);
    this.route(dt);
    const body = this.body, working = body === "work";
    Object.assign(p, freshPose(), { body, seated: working, laptop: working });
    const { move } = this;
    if (move === "none") {
      if (working) this.work();
      else this.act(dt, body);
    } else {
      const s = n.t - n.moveAt, from = BODIES[n.moveFrom]!, to = BODIES[n.moveTo]!;
      if (move === "sit") this.sitDown(s, from);
      else if (move === "stand") this.standUp(s, to);
      else if (move === "rush") this.rush(s, from, to);
      else if (move === "hop") this.hop(s, from, to);
      else if (this.glideAlong(from, to, s)) {
        this.finish();
        n.arrived = n.t;
      }
      if (move !== "rush") this.yaw.target = move === "sit" ? -0.15 : 0;
    }
    this.sleepOrWake();
    for (const spring of this.springs) spring.step(dt);
    p.talking ||= this.talk.value > 0.06;
    p.lean += 0.22 * this.drag.value;
    this.moveHands(dt);
    this.chooseHands();
    n.tongueOut = mix(n.tongueOut, working && move === "none" ? n.tongue : 0, ease(14, dt));
    if (n.t > n.blinkNext) {
      n.blinkAt = n.t;
      n.blinkNext = n.t + (this.random() < 0.2 ? 0.28 : 2 + this.random() * 3.2);
    }
    const blink = (n.t - n.blinkAt) / 0.19;
    p.lid = this.wide.value * (1 - (blink < 1 ? Math.sin(Math.PI * clamp(blink) ** 0.7) : 0)) * (working || p.seated ? 0.86 : 1);
    this.coverEars(dt);
    p.breath = Math.sin(n.t * 2.2) * 0.5 + 0.5;
    if (this.random() < dt * 0.22) n[this.random() < 0.5 ? "earL" : "earR"] = 1;
    n.earL *= Math.exp(-dt * 6);
    n.earR *= Math.exp(-dt * 6);
    const end = this.busy ? BODIES[n.moveTo] : this.body;
    n.offset = mix(n.offset, end === "edge" ? 0 : this.aside, ease(9, dt));
  }

  settle(): void {
    const { n } = this;
    n.at = this.spot;
    n.side = this.sidePlace || n.side;
    n.left = n.at < 0 ? 1 : 0;
    n.move = 0;
    n.body = BODIES.indexOf(this.wanted);
    n.mute = this.body === "mute" ? 1 : 0;
    n.muteAt = n.t;
    n.arrived = -9;
    n.sleptAt = this.body === "doze" ? n.t - 2 : -1;
    n.offset = this.body === "edge" ? 0 : this.aside;
    this.open.target = this.glow.target = this.body === "work" ? 1 : 0;
    this.sparks = [];
    for (const h of this.hands) h.up = h.upGoal = h.slamAt = h.downAt = 0;
    for (let i = 0; i < SETTLE_STEPS; i++) {
      n.blinkNext = n.t + 1;
      n.nextLook = Math.max(n.nextLook, n.t + 1);
      n.calm = this.body === "doze" ? n.calm : 0;
      if (this.body === "mute") n.muteAt = n.t;
      this.step(MAX_STEP_S);
      for (const spring of this.springs) spring.rest();
    }
    n.handsAt = -9;
    this.chooseHands();
  }

  private slots(): readonly (readonly [Numbers, string])[] {
    const all = (o: object): (readonly [Numbers, string])[] => Object.keys(o)
      .filter((k) => typeof (o as Numbers)[k] === "number" && !["stiffness", "damping"].includes(k)).map((k) => [o as Numbers, k] as const);
    return [this.n, ...this.springs, ...this.hands, ...this.hands.flatMap((h) => [h.lift, h.tapAt, h.power, h.hit])].flatMap(all);
  }
  snapshot(): number[] {
    return [VERSION, ...this.slots().map(([o, k]) => o[k]!)];
  }
  restore(values: readonly number[]): boolean {
    const slots = this.slots(), [version, ...rest] = values;
    if (version !== VERSION || rest.length !== slots.length || !rest.every(Number.isFinite)) return false;
    const index = (key: string): number => rest[slots.findIndex(([o, k]) => (o as unknown) === this.n && k === key)]!;
    const known = (key: string, list: readonly unknown[]): boolean => list[index(key)] !== undefined;
    if (!known("body", BODIES) || !known("moveFrom", BODIES) || !known("moveTo", BODIES) || !known("move", MOVES)) return false;
    if (!known("hands", TYPING) || !known("handsBefore", TYPING) || !known("tapHand", this.hands)) return false;
    slots.forEach(([o, k], i) => { o[k] = rest[i]!; });
    this.sparks = [];
    return true;
  }
}
