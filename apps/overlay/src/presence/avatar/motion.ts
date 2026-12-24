import { ACTIVITY_LOOKS, hexToLinear, MOOD_LOOKS, type Rgb } from "./looks.js";
import { ACTIVITIES, MOODS, type Activity, type Mood } from "./types.js";

const TAU_HIGHLIGHT = 0.07;
const TAU_ACTIVITY = 0.12;
const TAU_SECONDARY = 0.19;
const TAU_MOOD = 0.26;
const GENTLE_SLOWER = 2.5;
const GENTLE_START_S = 0.6;

export const HISTORY = 16;
const HISTORY_STEP = 0.022;
const PHASE_WRAP = 7200;
const TURN = Math.PI * 2;

type Vec = Record<string, number>;

const CARRIED = ["level", "time", "spin", "flow", "twist", "orbitPhase", "shapePhase", "pullPhase"] as const;

const SLOW: ReadonlySet<string> = new Set(["relief", "wave", "waveFreq", "bumps", "bumpHeight", "dotBlots", "dashBlots", "shape"]);

const without = (look: object, key: string): object =>
  Object.fromEntries(Object.entries(look).filter(([k]) => k !== key));
const ACTIVITY_VECS = vecs(ACTIVITIES, (k) => without(ACTIVITY_LOOKS[k], "colors"));
const MOOD_VECS = vecs(MOODS, (k) => without(MOOD_LOOKS[k], "tint"));
const PALETTES = Object.fromEntries(
  ACTIVITIES.map((k) => [k, ACTIVITY_LOOKS[k].colors.map(hexToLinear)]),
) as unknown as Record<Activity, readonly [Rgb, Rgb, Rgb]>;
const TINTS = Object.fromEntries(MOODS.map((k) => [k, hexToLinear(MOOD_LOOKS[k].tint)])) as Record<Mood, Rgb>;

function vecs<K extends string>(keys: readonly K[], pick: (k: K) => object): Record<K, Vec> {
  return Object.fromEntries(keys.map((k) => [k, pick(k)])) as Record<K, Vec>;
}

export interface Frame {
  time: number;
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
  spin: number;
  flow: number;
  twist: number;
  orbitPhase: number;
  energy: number;
  wobble: number;
  freq: number;
  sharp: number;
  swirl: number;
  shape: number;
  shapePhase: number;
  spark: number;
  relief: number;
  wave: number;
  waveFreq: number;
  bumps: number;
  bumpHeight: number;
  dotBlots: number;
  dashBlots: number;
  dir: number;
  focus: number;
  brightness: number;
  level: number;
  history: Float32Array;
  pull: number;
  pullPhase: number;
  scale: number;
  stretch: number;
  tilt: number;
  x: number;
  y: number;
}

const ease = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

class Spring {
  x = 0;
  v = 0;
  step(target: number, dt: number, stiffness: number, damping: number): void {
    const w = Math.sqrt(stiffness);
    const n = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (stiffness * (target - this.x) - 2 * damping * w * this.v) * h;
      this.x += this.v * h;
    }
  }
}

export class Motion {
  reduced = false;
  gentle = false;
  private sinceState = Infinity;
  private activity: Activity;
  private mood: Mood = "neutral";
  private intensity = 0;
  private level = 0;

  private readonly act: Vec;
  private readonly feel: Vec = { ...MOOD_VECS.neutral };
  private readonly palette: [number[], number[], number[]];
  private readonly tint: number[] = [...TINTS.neutral];
  private readonly swell = new Spring();
  private readonly pop = new Spring();
  private hopPhase = 0;
  private rockPhase = 0;
  private breathPhase = 0;
  private historyClock = 0;

  readonly frame: Frame = {
    time: 0, a: [0, 0, 0], b: [0, 0, 0], c: [0, 0, 0],
    spin: 0, flow: 0, twist: 0, orbitPhase: 0, energy: 0, wobble: 0, freq: 1, sharp: 0, swirl: 0, shape: 0, shapePhase: 0, spark: 0,
    relief: 0, wave: 0, waveFreq: 1, bumps: 1, bumpHeight: 1, dotBlots: 0, dashBlots: 0, dir: 0, focus: 0, brightness: 1, level: 0, history: new Float32Array(HISTORY),
    pull: 0, pullPhase: 0, scale: 1, stretch: 0, tilt: 0, x: 0, y: 0,
  };

  constructor(initial: Activity, seed = 0) {
    this.activity = initial;
    this.act = { ...ACTIVITY_VECS[initial] };
    this.palette = PALETTES[initial].map((c) => [...c]) as [number[], number[], number[]];
    this.frame.spin = seed * TURN;
    this.frame.flow = seed * 40;
    this.step(0);
  }

  setState(next: Activity): void {
    if (next === this.activity) return;
    this.activity = next;
    this.sinceState = 0;
    if (this.gentle) return;
    this.breathPhase = 0;
    if (!this.reduced) this.pop.v += 5.5;
  }

  setMood(mood: Mood, intensity: number): void {
    this.mood = mood;
    this.intensity = clamp01(intensity);
  }

  setLevel(level: number): void {
    this.level = clamp01(level);
  }

  settle(): void {
    this.approach(1, 1, 1, 1);
    this.swell.x = this.pop.x = this.swell.v = this.pop.v = 0;
    this.frame.history.fill(0);
    this.step(0);
  }

  snapshot(): number[] {
    const f = this.frame;
    return [
      ...CARRIED.map((k) => f[k]), this.hopPhase, this.rockPhase, this.breathPhase,
      this.swell.x, this.swell.v, this.pop.x, this.pop.v, this.level, this.historyClock,
      ...Object.values(this.act), ...this.palette.flat(), ...f.history,
    ];
  }

  restore(values: readonly number[]): boolean {
    if (values.length !== this.snapshot().length || !values.every(Number.isFinite)) return false;
    let i = 0;
    const next = (): number => values[i++]!;
    const f = this.frame;
    for (const k of CARRIED) f[k] = next();
    this.hopPhase = next();
    this.rockPhase = next();
    this.breathPhase = next();
    this.swell.x = next();
    this.swell.v = next();
    this.pop.x = next();
    this.pop.v = next();
    this.level = next();
    this.historyClock = next();
    for (const key of Object.keys(this.act)) this.act[key] = next();
    for (const colour of this.palette) for (let ch = 0; ch < 3; ch++) colour[ch] = next();
    for (let h = 0; h < HISTORY; h++) f.history[h] = next();
    return true;
  }

  get calm(): boolean {
    const moving = Math.abs(this.pop.v) > 0.02 || this.level > 0.01 || this.swell.x > 0.01;
    if (moving) return false;
    if (this.reduced) return true;
    const f = this.frame;
    return this.activity === "idle" && (this.act.energy ?? 0) < 0.34 && f.shape < 0.02
      && (this.feel.hop ?? 0) < 0.05 && (this.feel.rock ?? 0) < 0.05;
  }

  step(dt: number): Frame {
    if (dt > 0) {
      this.sinceState += dt;
      const look = this.gentle ? (dt * smooth(this.sinceState, 0, GENTLE_START_S)) / GENTLE_SLOWER : dt;
      this.approach(ease(look, TAU_ACTIVITY), ease(look, TAU_HIGHLIGHT), ease(look, TAU_SECONDARY), ease(dt, TAU_MOOD));
    }
    const f = this.frame;
    const act = this.act as unknown as Omit<(typeof ACTIVITY_LOOKS)["idle"], "colors">;
    const feel = this.feel as unknown as Omit<(typeof MOOD_LOOKS)["neutral"], "tint">;
    const still = this.reduced ? 0 : 1;
    const tempo = feel.tempo * (this.reduced ? 0.3 : 1);

    f.time = (f.time + dt) % PHASE_WRAP;
    f.spin = (f.spin + dt * act.spin * tempo) % TURN;
    f.flow = (f.flow + dt * act.flow * tempo * (1 + 0.8 * f.level)) % PHASE_WRAP;
    f.twist = (f.twist + dt * act.swirl * tempo * 0.5) % PHASE_WRAP;
    f.orbitPhase = (f.orbitPhase + dt * 1.2 * tempo) % TURN;
    f.shapePhase = (f.shapePhase + (dt * act.shape * tempo) / 1.9) % 4;

    this.mixColors(f, feel.tintAmount, feel.saturation);
    f.energy = act.energy;
    f.freq = feel.freq;
    f.sharp = feel.sharp * still;
    f.swirl = act.swirl;
    f.shape = act.shape;
    f.spark = feel.spark;
    f.relief = act.relief;
    f.wave = act.wave * (feel.wobbleMul + feel.wobbleAdd * 9) * (this.reduced ? 0.6 : 1);
    f.waveFreq = act.waveFreq * (feel.freq / MOOD_LOOKS.neutral.freq);
    f.bumps = act.bumps;
    f.bumpHeight = act.bumpHeight;
    f.dotBlots = act.dotBlots;
    f.dashBlots = act.dashBlots;
    f.dir = act.dir;
    f.focus = feel.focus;
    f.brightness = feel.brightness;
    f.wobble = (act.wobble * feel.wobbleMul + feel.wobbleAdd) * (this.reduced ? 0.35 : 1);

    this.swell.step(this.level * still, dt, 420, feel.damping);
    this.pop.step(0, dt, 190, feel.damping);
    f.level = Math.max(0, lerp(this.level, this.swell.x, still));
    this.pushHistory(dt, this.level);

    this.breathPhase = (this.breathPhase + dt / 2.8) % 1;
    const p = this.breathPhase;
    const inhale = smooth(p, 0, 0.68) * (1 - smooth(p, 0.72, 0.95));
    const gulp = bump(p, 0.84, 0.07);
    f.pull = act.pull * (this.reduced ? 0.5 : 0.45 + 0.55 * inhale);
    f.pullPhase = (f.pullPhase + dt * act.pull * (0.35 + 1.1 * inhale) * (this.reduced ? 0.15 : 1)) % PHASE_WRAP;

    this.hopPhase = (this.hopPhase + dt * 1.25 * tempo) % 1;
    this.rockPhase = (this.rockPhase + dt * 1.1 * tempo) % 1;
    const hop = feel.hop * still;
    const h = this.hopPhase;
    const air = h < 0.62 ? Math.sin((h / 0.62) * Math.PI) : 0;
    const land = bump(h, 0.69, 0.07);
    const rock = Math.sin(this.rockPhase * TURN) * feel.rock * still;
    const breath = Math.sin(f.time * 1.45 * (0.6 + 0.4 * feel.tempo)) * 0.02 * (1 - f.level) * still;

    f.scale = act.scale * feel.scale * (1 + breath + 0.11 * f.level + act.pull * (0.07 * gulp - 0.06 * inhale) * still + 0.16 * this.pop.x);
    f.stretch = hop * (air * 0.07 - land * 0.13) - feel.sag * 0.6;
    f.tilt = feel.tilt * (1 + 0.35 * Math.sin(f.time * 1.3) * still) + rock * 0.22;
    f.x = rock * 0.07 + feel.tilt * 0.1 * Math.sin(f.time * 0.65) * still;
    f.y = hop * (air * 0.13 - land * 0.03) - feel.sag;
    return f;
  }

  private approach(kAct: number, kHighlight: number, kSecondary: number, kMood: number): void {
    const goalAct = ACTIVITY_VECS[this.activity];
    for (const key in this.act) this.act[key] = lerp(this.act[key]!, goalAct[key]!, SLOW.has(key) ? kSecondary : kAct);
    const to = PALETTES[this.activity];
    const rates = [kAct, kSecondary, kHighlight];
    this.palette.forEach((from, i) => {
      for (let ch = 0; ch < 3; ch++) from[ch] = lerp(from[ch]!, to[i as 0 | 1 | 2][ch]!, rates[i]!);
    });
    const mood = MOOD_VECS[this.mood];
    const rest = MOOD_VECS.neutral;
    for (const key in this.feel) {
      const goal = lerp(rest[key]!, mood[key]!, this.intensity);
      this.feel[key] = lerp(this.feel[key]!, goal, kMood);
    }
    const tint = TINTS[this.mood];
    if (this.mood !== "neutral") for (let ch = 0; ch < 3; ch++) this.tint[ch] = lerp(this.tint[ch]!, tint[ch]!, kMood);
  }

  private mixColors(f: Frame, amount: number, saturation: number): void {
    const out = [f.a, f.b, f.c];
    const share = [1, 0.8, 0.55];
    out.forEach((dst, i) => {
      const src = this.palette[i]!;
      const k = amount * share[i]!;
      for (let ch = 0; ch < 3; ch++) dst[ch] = lerp(src[ch]!, this.tint[ch]!, k);
      const luma = dst[0] * 0.2126 + dst[1] * 0.7152 + dst[2] * 0.0722;
      for (let ch = 0; ch < 3; ch++) dst[ch] = Math.max(0, lerp(luma, dst[ch]!, saturation));
    });
  }

  private pushHistory(dt: number, level: number): void {
    const h = this.frame.history;
    this.historyClock += dt;
    while (this.historyClock >= HISTORY_STEP) {
      this.historyClock -= HISTORY_STEP;
      h.copyWithin(1, 0);
      h[0] = level;
    }
  }
}

export function clamp01(v: number): number {
  return v > 0 ? Math.min(1, v) : 0;
}
function smooth(x: number, from: number, to: number): number {
  const t = clamp01((x - from) / (to - from));
  return t * t * (3 - 2 * t);
}
function bump(x: number, at: number, width: number): number {
  const d = (x - at) / width;
  return Math.exp(-d * d);
}
