import { FIGURE_NAMES, type Activity, type FigureName, type IdleAct, type Place, PLACES } from "./types.js";
import { dash, edge, idle, listening, mute, speaking, stand, thinking } from "./poses.js";
import { at, type Hand, newHand, wipe } from "./pixels.js";
import { WORK, working } from "./work.js";

export type State = Exclude<Activity, "attention">;
const MODES = [
  "idle", "listening", "thinking", "working", "speaking", "mute", "greet", "edge", "land", "rush", "drag", "duck", "hide", "sit", "rise",
] as const;
type Mode = (typeof MODES)[number];

const TICK_MS = 1000 / 12;
const DASH_MS = 52.5;
const DASH_TICKS = 8;
const MARK = 7331;
const LOOK_TICKS = 30;
const SILENCE_TICKS = 36;
const MIDDLE = 66;
const MIDDLES: Partial<Record<Mode, number>> = { working: 54, sit: 54, rise: 54, listening: 58, thinking: 64, mute: 60 };
const EDGE_MIDDLE = 102;
const EDGE_STEP = 18;
const GOING = [0, 0, 0, 0, 6, 20, 40, 62];
const COMING = [-58, -34, -14, -4, 0];
const DUCKING = [12, 34, 60];
const OUT = [58, 36, 18, 6, -2, 0];
const HIDING = [8, 26, 50, 70];
const PEEK = [70, 70, 70, 52, 50, 50, 50, 50, 34, 24, 22, 22, 22, 22, 22, 22, 22, 22, 22, 22, 12, 2, -1, 0];
const SHY = [6, 18, 30, 40, 42, 42, 42, 42, 42, 42, 42, 30, 24, 22, 22, 22, 22, 22, 22, 22, 22, 12, 3, -1, 0];
const ACT_STARTS: Readonly<Record<IdleAct, number>> = { stars: 88, doze: 190 };
const CONJURE = 36;
const STILL = 60;
const STILL_WORK = 72;

export interface Framing {
  readonly mirrored: boolean;
  readonly middle: number;
}

export class Motion {
  state: State;
  mode: Mode = "idle";
  private place: Place;
  private from: Place = "free";
  private muted = false;
  private peeking = false;
  private mirrored: boolean;
  private frame = 0;
  private since = 0;
  private out = OUT.length;
  private blinkAt = 30;
  private heard = 0;
  private level = 0;
  private quiet = SILENCE_TICKS;
  private speed = 0;
  private gaze = 0;
  private gazeLeft = 0;
  private names: readonly FigureName[] = FIGURE_NAMES;
  private turns = 0;
  private hand: Hand = newHand();
  private readonly random: () => number;

  constructor(state: State, place: Place = "free", random: () => number = Math.random) {
    this.state = state;
    this.place = place;
    this.mirrored = place === "left";
    this.random = random;
    this.settle();
  }

  get interval(): number {
    return this.mode === "rush" || this.mode === "drag" ? DASH_MS : TICK_MS;
  }
  get figure(): FigureName {
    return at(this.names, this.turns % this.names.length);
  }

  setLevel(level: number): void {
    this.level = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    if (this.level > 0) this.quiet = 0;
  }
  setMuted(on: boolean): void {
    this.muted = on;
  }
  peek(on: boolean): void {
    this.peeking = on;
  }
  setPlace(place: Place): void {
    if (place === this.place) return;
    this.from = this.place;
    this.place = place;
    this.mirrored = place === "right" || (place === "free" && this.from === "left");
    this.enter("rush");
  }
  setVelocity(x: number, y: number): void {
    this.speed = Number.isFinite(x + y) ? Math.min(1, Math.hypot(x, y)) : 0;
    if (this.mode === "rush" || this.speed < 0.15) return;
    if (Math.abs(x) > 0.1) this.mirrored = x > 0;
    if (this.mode !== "drag") this.enter("drag");
  }
  setGaze(x: number, y: number): void {
    if (!Number.isFinite(x + y)) return;
    this.gaze = x;
    this.gazeLeft = LOOK_TICKS;
  }
  setFigures(names: readonly FigureName[] | null): void {
    const known = names?.filter((name) => FIGURE_NAMES.includes(name)) ?? [];
    this.names = known.length > 0 ? known : FIGURE_NAMES;
    this.turns = 0;
  }
  nextFigure(): void {
    this.turns++;
    if (this.mode === "working") this.frame = CONJURE;
  }
  play(act: IdleAct): void {
    if (this.mode === "idle") this.since = ACT_STARTS[act];
  }

  settle(): void {
    this.mode = this.target();
    this.mirrored = this.place === "free" ? this.mirrored : this.place === "left";
    this.out = OUT.length;
    this.since = STILL;
    this.frame = this.mode === "working" ? STILL_WORK : 20;
    this.blinkAt = this.frame + 30;
    this.speed = 0;
    this.gazeLeft = 0;
  }

  tick(): void {
    this.frame++;
    this.since++;
    this.out++;
    this.quiet++;
    if (this.gazeLeft > 0) this.gazeLeft--;
    this.heard = Math.max(this.level, this.heard - 0.06);
    if (this.frame > this.blinkAt + 1) this.blinkAt = this.frame + 26 + Math.floor(this.random() * 40);
    if (this.mode === "working" && this.frame >= WORK) {
      this.frame = 0;
      this.blinkAt = CONJURE + Math.floor(this.random() * 40);
      this.turns++;
    }
    const next = this.next();
    if (next !== undefined) this.enter(next);
  }

  draw(): Framing {
    wipe();
    this.pose();
    return { mirrored: this.mirrored, middle: this.middle() };
  }

  snapshot(): readonly number[] {
    return [
      MARK, MODES.indexOf(this.mode), PLACES.indexOf(this.place), PLACES.indexOf(this.from), Number(this.mirrored), this.frame, this.since,
      this.out, this.blinkAt, this.heard, this.level, Math.min(this.quiet, SILENCE_TICKS), this.speed, this.gaze, this.gazeLeft, this.turns,
      ...this.hand.seen, ...this.hand.from,
    ];
  }
  restore(values: readonly number[]): boolean {
    if (values.length !== this.snapshot().length || values[0] !== MARK || !values.every(Number.isFinite)) return false;
    const v = (i: number): number => values[i] ?? 0;
    const mode = MODES[v(1)], place = PLACES[v(2)], from = PLACES[v(3)];
    if (mode === undefined || place === undefined || from === undefined) return false;
    this.mode = mode;
    this.place = place;
    this.from = from;
    this.mirrored = v(4) === 1;
    [this.frame, this.since, this.out, this.blinkAt] = [v(5), v(6), v(7), v(8)];
    [this.heard, this.level, this.quiet, this.speed] = [v(9), v(10), v(11), v(12)];
    [this.gaze, this.gazeLeft, this.turns] = [v(13), v(14), v(15)];
    this.hand = { seen: [v(16), v(17), v(18)], from: [v(19), v(20), v(21)] };
    return true;
  }

  private enter(mode: Mode, since = 0): void {
    if (mode === "working") {
      this.frame = 0;
      this.blinkAt = CONJURE + 10;
    }
    if (this.mode === "duck" || (this.mode === "rush" && mode !== "edge")) this.out = 0;
    this.mode = mode;
    this.since = since;
  }

  private target(): Mode {
    if (this.muted && (this.state === "idle" || this.state === "listening")) return "mute";
    if (this.place === "free" || this.state !== "idle") return this.state;
    return this.peeking ? "greet" : "edge";
  }

  private next(): Mode | undefined {
    const target = this.target();
    const go = target === "working" ? "sit" : target;
    switch (this.mode) {
      case "rush":
        if (this.since < DASH_TICKS) return undefined;
        if (this.place === "free") return "land";
        this.mirrored = this.place === "left";
        return go;
      case "drag":
        if (this.speed >= 0.15) return undefined;
        if (this.place === "free") return "land";
        this.mirrored = this.place === "left";
        return go;
      case "land":
        return this.since > 2 ? go : undefined;
      case "edge":
        return target === "edge" ? undefined : "duck";
      case "duck":
        return this.since > 2 ? go : undefined;
      case "hide":
        return this.since > 3 ? go : undefined;
      case "sit":
        return this.since > 11 ? "working" : undefined;
      case "working":
        return target === "working" ? undefined : "rise";
      case "rise":
        return this.since > 6 ? (target === "edge" ? "hide" : go) : undefined;
      default:
        if (target === this.mode) return undefined;
        return target === "edge" ? "hide" : go;
    }
  }

  private middle(): number {
    const { mode, since } = this;
    if (mode === "edge" || mode === "duck") return EDGE_MIDDLE;
    if (mode === "rush") return MIDDLE + (this.place === "free" ? at(COMING, since) : at(GOING, since) + (this.from === "free" ? 0 : at(COMING, since)));
    const own = MIDDLES[mode] ?? MIDDLE;
    if (this.place === "free" || mode === "drag") return own;
    return own + EDGE_STEP - (mode === "hide" ? at(HIDING, since) : at(OUT, this.out));
  }

  private look(): string {
    if (this.gazeLeft === 0) return "";
    return (this.mirrored ? -this.gaze : this.gaze) < -0.2 ? "left" : "front";
  }

  private pose(): void {
    const { frame: f, since: n, hand } = this;
    const blink = f >= this.blinkAt;
    const voiced = this.quiet < SILENCE_TICKS;
    switch (this.mode) {
      case "idle": return idle(f, hand, { n, blink, look: this.look() });
      case "listening": return listening(f, hand, { n, blink, level: this.heard });
      case "thinking": return thinking(f, hand, { n, blink });
      case "speaking": return speaking(hand, { n, blink, level: voiced ? this.level : -1 });
      case "mute": return mute(f, hand, { n });
      case "working": return working(f, hand, this.figure, { blink: blink && f > CONJURE });
      case "sit": return working(0, hand, this.figure, { intro: n });
      case "rise": return working(0, hand, this.figure, { intro: 8 - n });
      case "greet": return stand(f, hand, { n, blink, handUp: true, look: this.look() === "left" ? "head_left" : "head" });
      case "land": return stand(f, hand, { drop: at([5, 3, 1], n) });
      case "hide": return stand(f, hand, { blink });
      case "rush": return dash(f, { k: (n + 1) / DASH_TICKS, step: n < DASH_TICKS / 2 ? 0 : 4 });
      case "drag": return dash(f, { k: 0.2 + 0.25 * this.speed, step: n >> 1 });
      case "duck": return edge({ lean: at(DUCKING, n), grip: n < 2 ? 1 : 0 });
      case "edge": return this.peep(f, n, blink);
    }
  }

  private peep(f: number, n: number, blink: boolean): void {
    if (n < PEEK.length) {
      const face = n > 14 && n < 17 ? "edge_blink" : n > 16 ? "edge" : "edge_left";
      return edge({ lean: at(PEEK, n), grip: n > 4 ? 1 : n > 2 ? 2 : 0, face, curl: n > 19 && n < 23 ? -1 : 0 });
    }
    const c = (n - PEEK.length) % 150;
    const look = this.look();
    if (c > 118 && look === "") {
      const lean = at(SHY, c - 119);
      return edge({ lean, face: blink ? "edge_blink" : "edge_left", curl: lean > 2 && lean < 30 ? 1 : 0 });
    }
    const up = f % 24 > 12;
    const aside = look === "" ? c > 40 && c < 70 : look === "left";
    edge({ bob: up ? 1 : 0, curl: f % 24 > 14 ? 1 : up ? -1 : 0, face: blink ? "edge_blink" : aside ? "edge_left" : "edge" });
  }
}
