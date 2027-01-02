import { ACT_NAMES, ACTS, type Act, chooseIdle, FREQUENCY, JOINTS, MUTED, type Pose, REST, type State } from "./acts.js";
import { chase, clamp, ease, lerp } from "./num.js";
import { FIGURE_NAMES, type FigureName, type IdleAct, type Place, PLACES } from "./types.js";

const FIGURE_SECONDS = 4.8;
const PRESS_AT = 0.8;
const GAZE_SECONDS = 2.5;
const FLIGHT_SECONDS = 0.42;
const FLIGHT_SPEED = 0.95;
const VOICE_MEMORY_SECONDS = 3;
const GENTLE = 0.6;
const WORKING_TEMPO = 1.5;
const POSE_KIND = 7303;
const STATES: readonly State[] = ["idle", "listening", "thinking", "working", "speaking"];
const { sin } = Math;

const sideOf = (place: Place): number => (place === "left" ? -1 : place === "right" ? 1 : 0);

export function ownVoice(t: number): number {
  const phrase = sin(t * 0.9) + 0.45 * sin(t * 2.3 + 1);
  const talking = ease(-0.5, -0.1, phrase);
  return talking * (0.15 + 0.6 * Math.abs(sin(t * 7.1 + 1.7 * sin(t * 1.9))) ** 1.6 * (0.6 + 0.4 * sin(t * 3.1 + 2)));
}

export class Motion {
  readonly pose: Pose = { ...REST };
  private readonly speedOf: Pose = Object.fromEntries(JOINTS.map((j) => [j, 0])) as Pose;

  gentle = false;
  t = 10;
  voice = 0;
  vx = 0;
  vy = 0;
  flying = 0;
  readonly gaze = { x: 0, y: 0 };
  lid = 1;
  press = 1;
  figure: FigureName = FIGURE_NAMES[0];

  private act: Act = "rest";
  private since = 0;
  private left = 4;
  private cycle = 0;
  private figures: readonly FigureName[] = FIGURE_NAMES;
  private figureAt = 0;
  private level = 0;
  private heard = VOICE_MEMORY_SECONDS;
  private goalX = 0;
  private goalY = 0;
  private place: Place;
  private flight = 0;
  private way = 0;
  private side: number;
  private muted = false;
  private cover = 0;
  private peeking = false;
  private peekAmount = 0;
  private look = { x: 0, y: 0, age: GAZE_SECONDS };
  private blinkIn = 2;
  private blinking = 0;

  constructor(private activity: State, place: Place, private readonly onFigure: () => void) {
    this.place = place;
    this.side = sideOf(place);
    if (activity !== "idle") this.act = activity;
    this.settle();
  }

  get state(): State {
    return this.activity;
  }

  get calm(): boolean {
    return this.activity === "idle" && this.flight <= 0 && this.look.age >= GAZE_SECONDS
      && Math.hypot(this.goalX, this.goalY, this.vx, this.vy) <= 0.02
      && Math.abs(this.cover - this.coverGoal) < 0.02
      && Math.abs(this.side - sideOf(this.place)) < 0.02;
  }

  setState(activity: State): void {
    if (activity === this.activity) return;
    this.activity = activity;
    if (activity === "working") {
      this.cycle = 0;
      this.press = 1;
    }
    this.begin(activity === "idle" ? "rest" : activity, 3);
  }

  setLevel(level: number): void {
    this.level = clamp(level || 0);
    if (this.level > 0.01) this.heard = 0;
  }

  setVelocity(x: number, y: number): void {
    this.goalX = clamp(x || 0, -1, 1);
    this.goalY = clamp(y || 0, -1, 1);
  }

  setGaze(x: number, y: number): void {
    this.look = { x: clamp(x || 0, -1, 1), y: clamp(y || 0, -1, 1), age: 0 };
  }

  setPlace(place: Place): void {
    if (place === this.place) return;
    this.way = Math.sign(sideOf(place) - sideOf(this.place));
    this.flight = FLIGHT_SECONDS;
    this.place = place;
    if (this.activity === "idle") this.begin(place === "free" ? "rest" : "doze", place === "free" ? 4 : 8);
  }

  setMuted(on: boolean): void {
    this.muted = on;
  }

  get covering(): number {
    return this.cover * (1 - this.flying);
  }

  private get coverGoal(): number {
    return this.muted && (this.activity === "idle" || this.activity === "listening") ? 1 : 0;
  }

  setPeek(on: boolean): void {
    this.peeking = on;
  }

  play(act: IdleAct): void {
    if (this.activity === "idle") this.begin(act, act === "stretch" || act === "wave" ? 2.7 : 7);
  }

  setFigures(names: readonly FigureName[] | null): void {
    const known = (names ?? FIGURE_NAMES).filter((n) => FIGURE_NAMES.includes(n));
    const list = known.length > 0 ? known : FIGURE_NAMES;
    if (list.length === this.figures.length && list.every((n, i) => n === this.figures[i])) return;
    this.figures = list;
    this.figureAt = -1;
    if (this.activity === "working" && this.cycle > 0.14) this.nextFigure();
    else this.openNext();
  }

  nextFigure(): void {
    if (this.activity === "working" && this.cycle < PRESS_AT) this.cycle = PRESS_AT;
  }

  settle(): void {
    this.flight = 0;
    this.vx = this.goalX;
    this.vy = this.goalY;
    this.flying = clamp(Math.hypot(this.vx, this.vy) * 1.25);
    this.side = sideOf(this.place);
    this.peekAmount = this.side !== 0 && this.peeking ? 1 : 0;
    this.cover = this.coverGoal;
    this.voice = 0;
    Object.assign(this.pose, this.goal());
    for (const j of JOINTS) this.speedOf[j] = 0;
  }

  step(dt: number, pace: number): void {
    const speed = this.activity === "working" ? pace * WORKING_TEMPO : pace;
    this.t += dt;
    this.since += dt;
    this.left -= dt;
    this.heard += dt;
    this.look.age += dt;
    this.flight -= dt;
    const looking = this.look.age < GAZE_SECONDS;
    this.gaze.x += ((looking ? this.look.x : 0) - this.gaze.x) * chase(7, dt);
    this.gaze.y += ((looking ? this.look.y : 0) - this.gaze.y) * chase(7, dt);
    const voice = this.activity === "speaking" && this.heard > VOICE_MEMORY_SECONDS ? ownVoice(this.t) : this.level;
    this.voice += (voice - this.voice) * chase(voice > this.voice ? 22 : 9, dt);
    const dash = this.flight > 0;
    this.vx += ((dash ? this.way * FLIGHT_SPEED : this.goalX) - this.vx) * chase(dash ? 16 : 7, dt);
    this.vy += (this.goalY - this.vy) * chase(7, dt);
    this.flying = clamp(Math.hypot(this.vx, this.vy) * 1.25);
    this.side += (sideOf(this.place) - this.side) * chase(5, dt);
    this.cover += (this.coverGoal - this.cover) * chase(6, dt);
    this.peekAmount += ((this.place !== "free" && this.peeking ? 1 : 0) - this.peekAmount) * chase(5, dt);

    if (this.activity === "working") this.beat(dt * speed);
    if (this.activity === "idle" && this.left < 0) {
      const { act, seconds } = chooseIdle(this.place !== "free");
      this.begin(act, seconds);
    }

    const goal = this.goal();
    const tempo = speed * (this.gentle ? GENTLE : 1);
    for (const j of JOINTS) {
      const w = FREQUENCY[j] * tempo * (j[0] === "b" && this.flying > 0.2 ? 1.5 : 1);
      const damping = j[0] === "e" ? 1 : 0.78;
      this.speedOf[j] += ((goal[j] - this.pose[j]) * w * w - 2 * damping * w * this.speedOf[j]) * dt;
      this.pose[j] += this.speedOf[j] * dt;
    }
    this.blink(dt);
  }

  snapshot(): number[] {
    return [
      POSE_KIND, STATES.indexOf(this.activity), ACT_NAMES.indexOf(this.act), PLACES.indexOf(this.place), FIGURE_NAMES.indexOf(this.figure),
      this.t, this.since, this.left, this.cycle, this.press, this.voice, this.heard, this.vx, this.vy, this.flying,
      this.flight, this.way, this.side, this.peekAmount, this.cover, this.gaze.x, this.gaze.y, this.blinkIn, this.blinking,
      ...JOINTS.map((j) => this.pose[j]), ...JOINTS.map((j) => this.speedOf[j]),
    ];
  }

  restore(values: readonly number[]): boolean {
    if (values.length !== this.snapshot().length || values[0] !== POSE_KIND || !values.every(Number.isFinite)) return false;
    const act = ACT_NAMES[values[2]!];
    const place = PLACES[values[3]!];
    const figure = FIGURE_NAMES[values[4]!];
    if (act === undefined || place === undefined || figure === undefined) return false;
    let i = 5;
    const next = (): number => values[i++]!;
    const same = STATES[values[1]!] === this.activity;
    this.t = next();
    const since = next();
    const left = next();
    const cycle = next();
    const press = next();
    if (same) {
      this.act = act;
      this.since = since;
      this.left = left;
      this.cycle = cycle;
      this.press = press;
      this.figure = figure;
      this.figureAt = Math.max(0, this.figures.indexOf(figure));
    }
    this.voice = next();
    this.heard = next();
    this.vx = next();
    this.vy = next();
    this.flying = next();
    this.flight = next();
    this.way = next();
    this.side = next();
    this.place = place;
    this.peekAmount = next();
    this.cover = next();
    this.gaze.x = next();
    this.gaze.y = next();
    this.blinkIn = next();
    this.blinking = next();
    for (const j of JOINTS) this.pose[j] = next();
    for (const j of JOINTS) this.speedOf[j] = next();
    return true;
  }

  private goal(): Pose {
    const { t } = this;
    const goal: Pose = { ...REST, ...ACTS[this.act]({ t, since: this.since, voice: this.voice, press: this.press }) };
    goal.up += 0.016 * sin(t * 1.25);
    goal.bp += 0.02 * sin(t * 1.25 + 1);
    if (this.flying > 0.01) this.fly(goal);
    if (Math.abs(this.side) * (1 - this.flying) > 0.01) this.lean(goal);
    for (const j of JOINTS) goal[j] = lerp(goal[j], MUTED[j] ?? goal[j], this.covering);
    const free = 1 - 0.6 * this.flying;
    goal.hy += this.gaze.x * 0.5 * free;
    goal.hp += this.gaze.y * 0.32 * free;
    if (this.look.age < GAZE_SECONDS && this.activity === "idle") goal.eo = Math.max(goal.eo, 0.95);
    return goal;
  }

  private begin(act: Act, seconds: number): void {
    this.act = act;
    this.since = 0;
    this.left = seconds;
  }

  private openNext(): void {
    this.figureAt = (this.figureAt + 1) % this.figures.length;
    this.figure = this.figures[this.figureAt]!;
  }

  private beat(dt: number): void {
    this.cycle += dt / FIGURE_SECONDS;
    if (this.cycle >= 1) {
      this.cycle -= 1;
      this.openNext();
      this.onFigure();
    }
    this.press = this.cycle > PRESS_AT ? ease(PRESS_AT, 0.96, this.cycle) : 1 - ease(0, 0.14, this.cycle);
  }

  private fly(goal: Pose): void {
    const k = ease(0, 0.8, this.flying);
    const way = Math.sign(this.vx) || 1;
    const { t } = this;
    const to: Partial<Pose> = {
      by: way * 0.5, br: -way * 0.62, bp: 0.08 - this.vy * 0.5, hy: way * 0.02, hp: -0.26, hr: way * 0.3,
      La: -0.5 + 0.08 * sin(t * 7), Ra: -0.5 + 0.08 * sin(t * 7 + 1), Lf: -0.75, Rf: -0.75, eo: 0.8, g: 0.5,
    };
    for (const j of JOINTS) goal[j] = lerp(goal[j], to[j] ?? goal[j], k);
  }

  private lean(goal: Pose): void {
    const s = this.side;
    const k = Math.abs(s) * (1 - this.flying);
    const q = this.peekAmount;
    const to: Partial<Pose> = {
      by: -s * (0.34 + 0.1 * q), br: s * (0.1 + 0.34 * q), hr: goal.hr * 0.5 - s * 0.16 * q, hy: goal.hy * 0.5 - s * 0.12,
    };
    if (s > 0) Object.assign(to, { La: 0.22 + 0.2 * q, Lf: 0.75, la: 0.25 });
    else Object.assign(to, { Ra: 0.22 + 0.2 * q, Rf: 0.75, ra: 0.25 });
    const working = this.activity === "working";
    for (const j of JOINTS) if (!working || j[0] === "b") goal[j] = lerp(goal[j], to[j] ?? goal[j], k);
    if (q > 0.3) {
      goal.eo = lerp(goal.eo, 1.05, q);
      goal.hp *= 1 - q;
    }
  }

  private blink(dt: number): void {
    this.blinkIn -= dt;
    if (this.blinkIn < 0) {
      this.blinking = 0.17;
      this.blinkIn = Math.random() < 0.16 ? 0.3 : 2.2 + Math.random() * 4.2;
    }
    this.blinking = Math.max(0, this.blinking - dt);
    this.lid = this.blinking > 0 ? 1 - sin((Math.PI * this.blinking) / 0.17) * 0.94 : 1;
  }
}
