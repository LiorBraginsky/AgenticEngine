/**
 * The art direction, as data. Tune the orb's character here.
 *
 * An Activity is a complete look. A Mood is a set of deltas applied on top, scaled by
 * intensity, so 6 x 8 combinations come from 14 entries and none is animated by hand.
 */
import type { Activity, Mood } from "./types.js";

export type Rgb = readonly [number, number, number];

export interface ActivityLook {
  /** Body, secondary and highlight colour (sRGB hex). */
  readonly colors: readonly [string, string, string];
  /** Rotation speed of the whole form. */
  readonly spin: number;
  /** Speed of the currents inside. */
  readonly flow: number;
  /** Glow, 0..1. */
  readonly energy: number;
  /** Surface deformation, as a fraction of the radius. */
  readonly wobble: number;
  readonly scale: number;
  /** How far the inside is wound into a vortex. */
  readonly swirl: number;
  /** Folding the body into a run of forms: torus, cube, hourglass, diamond, 0..1. */
  readonly shape: number;
  /** Drawing everything in: light streams towards the body and its face sinks into a funnel, 0..1. */
  readonly pull: number;
  /** Where voice waves travel: -1 inwards (hearing), +1 outwards (talking). */
  readonly dir: number;
  /** 1: the surface itself heaves in waves, for a voice. 0: it is a smooth ball. */
  readonly relief: number;
  /** Depth of the ripples in the lines, in radians, and how many fit on a line. */
  readonly wave: number;
  readonly waveFreq: number;
  /** How many bumps fit on the heaving surface. 1 is the base, less makes them wider and rarer. */
  readonly bumps: number;
  /** How tall they are and how far the body sways. 1 is the base, 0 a true ball. */
  readonly bumpHeight: number;
  /** How far blots of dots and of dashes spread over the lines. 0 none, 1 about a third of the surface. */
  readonly dotBlots: number;
  readonly dashBlots: number;
}

export const ACTIVITY_LOOKS: Readonly<Record<Activity, ActivityLook>> = {
  idle: {
    colors: ["#5566ff", "#9a7bff", "#7fd8ff"],
    spin: 0.16, flow: 0.28, energy: 0.28, wobble: 0.018, scale: 1, swirl: 0, shape: 0, pull: 0, dir: 0,
    relief: 0, wave: 0.075, waveFreq: 5.5, bumps: 1, bumpHeight: 1, dotBlots: 0, dashBlots: 0,
  },
  listening: {
    colors: ["#0fa9d8", "#22dcb4", "#b9fff4"],
    spin: 0.22, flow: 0.5, energy: 0.55, wobble: 0.028, scale: 1.04, swirl: 0.15, shape: 0, pull: 0, dir: -1,
    relief: 1, wave: 0.085, waveFreq: 7, bumps: 0.85, bumpHeight: 0.38, dotBlots: 1, dashBlots: 0.8,
  },
  thinking: {
    colors: ["#ff6a3d", "#e23fb4", "#ffc65c"],
    spin: 1.05, flow: 0.95, energy: 0.65, wobble: 0.042, scale: 0.97, swirl: 1, shape: 0, pull: 0, dir: 0,
    relief: 0, wave: 0.11, waveFreq: 7.5, bumps: 1, bumpHeight: 1, dotBlots: 1, dashBlots: 0.8,
  },
  working: {
    colors: ["#4a3cf5", "#d957d0", "#5fd4ff"],
    spin: 0.5, flow: 0.6, energy: 0.55, wobble: 0.012, scale: 1.02, swirl: 0, shape: 1, pull: 0, dir: 0,
    relief: 0, wave: 0.03, waveFreq: 9, bumps: 1, bumpHeight: 1, dotBlots: 1, dashBlots: 0,
  },
  speaking: {
    colors: ["#ff4f74", "#ff9a5a", "#ffc4e6"],
    spin: 0.35, flow: 0.75, energy: 0.75, wobble: 0.036, scale: 1.02, swirl: 0.1, shape: 0, pull: 0, dir: 1,
    relief: 1, wave: 0.12, waveFreq: 6, bumps: 1, bumpHeight: 1, dotBlots: 1, dashBlots: 0.8,
  },
  attention: {
    colors: ["#ffa51f", "#ff7a3a", "#fff0b8"],
    spin: 0.2, flow: 0.35, energy: 0.8, wobble: 0.016, scale: 0.93, swirl: 0, shape: 0, pull: 1, dir: 0,
    relief: 0, wave: 0.11, waveFreq: 4.5, bumps: 1, bumpHeight: 1, dotBlots: 1, dashBlots: 0.8,
  },
};

export interface MoodLook {
  readonly tint: string;
  /** How far the colours lean towards `tint` at full intensity, 0..1. */
  readonly tintAmount: number;
  readonly saturation: number;
  readonly brightness: number;
  /** Multiplies every speed. */
  readonly tempo: number;
  /** Multiplies and adds to the surface deformation. */
  readonly wobbleMul: number;
  readonly wobbleAdd: number;
  /** Size of the surface waves: higher is finer. */
  readonly freq: number;
  /** Bristling edge, 0..1. */
  readonly sharp: number;
  readonly scale: number;
  /** Hopping with squash and stretch, 0..1. */
  readonly hop: number;
  /** Rocking from side to side, 0..1. */
  readonly rock: number;
  /** Resting head tilt, radians. */
  readonly tilt: number;
  /** Sinking down, as a fraction of the radius. */
  readonly sag: number;
  /** Tight, crisp inner lines, 0..1. */
  readonly focus: number;
  /** A small curious light circling the body, 0..1. */
  readonly spark: number;
  /** Damping of the springs: lower is bouncier. */
  readonly damping: number;
}

const NEUTRAL: MoodLook = {
  tint: "#ffffff", tintAmount: 0, saturation: 1, brightness: 1, tempo: 1, wobbleMul: 1, wobbleAdd: 0,
  freq: 1.35, sharp: 0, scale: 1, hop: 0, rock: 0, tilt: 0, sag: 0, focus: 0, spark: 0, damping: 0.62,
};

export const MOOD_LOOKS: Readonly<Record<Mood, MoodLook>> = {
  neutral: NEUTRAL,
  joyful: { ...NEUTRAL, tint: "#ffc23d", tintAmount: 0.3, saturation: 1.4, brightness: 1.14, tempo: 1.3, wobbleAdd: 0.012, scale: 1.03, hop: 1, damping: 0.3 },
  playful: { ...NEUTRAL, tint: "#ff5fc8", tintAmount: 0.3, saturation: 1.12, brightness: 1.06, tempo: 1.45, wobbleAdd: 0.034, freq: 2.1, rock: 1, hop: 0.25, damping: 0.26 },
  calm: { ...NEUTRAL, tint: "#6fb6d9", tintAmount: 0.4, saturation: 0.9, brightness: 0.9, tempo: 0.45, wobbleMul: 0.6, freq: 0.95, damping: 0.95 },
  focused: { ...NEUTRAL, tint: "#4d5dff", tintAmount: 0.16, tempo: 0.85, wobbleMul: 0.15, scale: 0.94, focus: 1, damping: 0.9 },
  concerned: { ...NEUTRAL, tint: "#5b6bb5", tintAmount: 0.45, saturation: 0.75, brightness: 0.74, tempo: 0.55, wobbleMul: 0.8, scale: 0.9, sag: 0.09, damping: 0.95 },
  curious: { ...NEUTRAL, tint: "#4df0d0", tintAmount: 0.22, brightness: 1.06, tempo: 1.05, wobbleAdd: 0.016, tilt: 0.3, spark: 0.75, damping: 0.45 },
  grumpy: { ...NEUTRAL, tint: "#ff2b1f", tintAmount: 0.5, brightness: 0.95, tempo: 1.35, freq: 1.9, sharp: 1, scale: 0.95, rock: 0.2, damping: 0.5 },
};

/** sRGB hex to linear-light RGB: shading happens in linear, the shader encodes at the end. */
export function hexToLinear(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  const ch = (v: number): number => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [ch((n >> 16) & 255), ch((n >> 8) & 255), ch(n & 255)];
}
