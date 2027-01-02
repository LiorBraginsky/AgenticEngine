import { clamp, ease, lerp } from "./num.js";
import type { Activity, IdleAct } from "./types.js";

export const REST = {
  by: 0, bp: 0, br: 0, up: 0,
  hy: 0, hp: 0, hr: 0,
  La: 0, Lf: 0.1, Ra: 0, Rf: 0.1,
  la: 0, lf: 0, ra: 0, rf: 0,
  eo: 1, es: 0, ew: 1,
  g: 0.25,
};
export type Joint = keyof typeof REST;
export type Pose = Record<Joint, number>;
export const JOINTS = Object.keys(REST) as Joint[];

export const FREQUENCY: Readonly<Record<Joint, number>> = {
  by: 5, bp: 5, br: 5, up: 5, hy: 7.5, hp: 7.5, hr: 7.5, La: 8, Lf: 8, Ra: 8, Rf: 8,
  la: 11, lf: 11, ra: 11, rf: 11, eo: 16, es: 16, ew: 16, g: 6,
};

export interface Now {
  readonly t: number;
  readonly since: number;
  readonly voice: number;
  readonly press: number;
}
export type State = Exclude<Activity, "attention">;
export type Act = IdleAct | Exclude<State, "idle">;

const { sin, cos } = Math;
const drift = (t: number, seed = 0): number => sin(t * 0.73 + seed) * 0.6 + sin(t * 1.31 + seed * 2.1) * 0.4;

export const ACTS: Readonly<Record<Act, (now: Now) => Partial<Pose>>> = {
  rest: ({ t }) => ({
    hy: 0.1 * drift(t), hp: 0.05 + 0.04 * drift(t, 3), La: -0.25 + 0.06 * sin(t * 0.8), Ra: -0.25 + 0.06 * sin(t * 0.8 + 1), eo: 0.82, g: 0.2,
  }),
  doze: ({ t }) => ({
    hp: 0.3 + 0.05 * sin(t * 0.9), hr: 0.16, br: 0.04 * sin(t * 0.45), La: -0.35, Ra: -0.35, Lf: 0.75, Rf: 0.75, la: 0.2, ra: 0.2,
    eo: 0.25, g: 0.1, up: -0.02,
  }),
  stars: ({ t }) => ({ hp: -0.46, hy: 0.35 * sin(t * 0.22), hr: -0.08, bp: -0.1, La: -0.2, Ra: -0.2, ew: 1.06, g: 0.22 }),
  around: ({ t }) => ({ hy: 0.55 * sin(t * 0.8), by: 0.25 * sin(t * 0.8 - 0.5), hp: -0.04, La: -0.15, Ra: -0.15 }),
  stretch: ({ since }) => {
    const k = sin(Math.PI * clamp(since / 2.6));
    return { La: -0.2 + 1.1 * k, Ra: -0.2 + 1.1 * k, hp: -0.35 * k, up: 0.04 * k, bp: -0.12 * k, eo: 1 - 0.8 * k };
  },
  wave: ({ t, since }) => {
    const k = ease(0, 0.5, since) * (1 - ease(2, 2.6, since));
    return { Ra: -0.1 + 0.95 * k, ra: k * (0.35 + 0.5 * sin(t * 9)), Rf: 0.15, hr: -0.14 * k, es: k, g: 0.35 };
  },
  listening: ({ t, voice: v }) => ({
    bp: 0.1, hr: 0.2 + 0.03 * sin(t * 0.9), hp: -0.02 + 0.09 * v, hy: -0.08, La: 0.62, Lf: 0.35, la: 0.55, lf: 0.35, Ra: -0.25, Rf: 0.35,
    eo: 1.1, ew: 1.08, g: 0.3 + 0.5 * v, up: 0.01,
  }),
  thinking: ({ t }) => ({
    by: 0.18 * sin(t * 0.5), hy: 0.42 + 0.1 * sin(t * 0.5), hp: -0.26 + 0.04 * sin(t * 0.7), hr: -0.14, Ra: 0.85, Rf: 1, ra: 0.7, rf: 0.55,
    La: -0.3, Lf: 0.65, la: 0.1, eo: 0.66, g: 0.12, up: 0.015 * sin(t * 0.6),
  }),
  working: ({ t, press: m }) => {
    const c = t * 1.9;
    const o = 1 - m;
    return {
      bp: 0.1 + 0.05 * m, hp: 0.2 + 0.1 * m, hy: 0.1 * sin(c) * o, hr: 0.07 * sin(c - 0.6) * o, by: 0.07 * sin(c - 0.4) * o,
      La: 0.1 * o + 0.4 * sin(c) * o - 0.05 * m, Lf: lerp(0.42 + 0.2 * cos(c), 1.22, m), la: 0.1 + 0.3 * sin(c - 0.5) * o, lf: 0.2 + 0.25 * m,
      Ra: 0.1 * o - 0.4 * sin(c) * o - 0.05 * m, Rf: lerp(0.42 - 0.2 * cos(c), 1.22, m), ra: 0.1 - 0.3 * sin(c - 0.5) * o, rf: 0.2 + 0.25 * m,
      eo: 0.8 + 0.2 * o, g: 0.2, up: -0.012 * m,
    };
  },
  speaking: ({ t, voice: v }) => ({
    by: 0.1 * drift(t * 1.2), hp: -0.04 - 0.12 * v, hy: 0.16 * drift(t * 1.4, 2), hr: 0.08 * drift(t * 1.1, 5),
    La: 0.08 + 0.34 * drift(t * 1.9) + 0.45 * v, Lf: 0.6 + 0.25 * drift(t * 1.6, 1), la: 0.25 * drift(t * 2.3) + 0.3 * v,
    Ra: 0.08 + 0.34 * drift(t * 1.8, 4) + 0.45 * v, Rf: 0.6 + 0.25 * drift(t * 1.5, 6), ra: 0.25 * drift(t * 2.2, 3) + 0.3 * v,
    eo: 1 - 0.15 * v, es: 0.25 + 0.3 * drift(t * 0.5), g: 0.35 + 0.9 * v, up: 0.018 * v,
  }),
};

export const MUTED: Partial<Pose> = { hp: 0.1, hy: 0, hr: 0, by: 0, eo: 0.12, es: 0 };

export const ACT_NAMES = Object.keys(ACTS) as Act[];

type Choice = readonly [IdleAct, number, number, number];
const FREE: readonly Choice[] = [["rest", 0.3, 5, 3], ["doze", 0.25, 9, 3], ["stars", 0.2, 5, 3], ["around", 0.13, 5, 3], ["stretch", 0.08, 2.7, 0], ["wave", 0.04, 2.7, 0]];
const AT_EDGE: readonly Choice[] = [["doze", 0.55, 9, 4], ["stars", 0.25, 5, 4], ["around", 0.2, 5, 4]];

export function chooseIdle(atEdge: boolean, random: () => number = Math.random): { act: IdleAct; seconds: number } {
  const choices = atEdge ? AT_EDGE : FREE;
  let r = random();
  const [act, , least, extra] = choices.find(([, chance]) => (r -= chance) < 0) ?? choices[0]!;
  return { act, seconds: least + random() * extra };
}
