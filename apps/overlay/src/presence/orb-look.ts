/**
 * How the GPU orb looks in each presence state: three colours it swirls between, how fast
 * the swirl turns and how bright the glow is. DOM-free so it is testable; gl-orb.ts draws it.
 *
 * Colours are linear 0..1 RGB. The orb never jumps between looks: approachLook() eases the
 * current look toward the state's look every frame, so a state change reads as a colour flow.
 */
import type { PresenceState } from "./state.js";

export type Rgb = readonly [number, number, number];

export interface OrbLook {
  readonly a: Rgb;
  readonly b: Rgb;
  readonly c: Rgb;
  /** Swirl speed; above 1 an orbiting spark shows (working). */
  readonly spin: number;
  /** Glow and rim brightness 0..1. */
  readonly energy: number;
}

export const ORB_LOOKS: Readonly<Record<PresenceState, OrbLook>> = {
  idle: { a: [0.42, 0.47, 1.0], b: [0.7, 0.55, 1.0], c: [0.55, 0.9, 1.0], spin: 0.35, energy: 0.25 },
  listening: { a: [0.16, 0.78, 0.92], b: [0.35, 0.95, 0.8], c: [0.7, 0.98, 1.0], spin: 0.55, energy: 0.7 },
  thinking: { a: [0.98, 0.45, 0.3], b: [0.92, 0.32, 0.82], c: [1.0, 0.8, 0.4], spin: 1.0, energy: 0.8 },
  working: { a: [0.38, 0.32, 0.98], b: [0.95, 0.42, 0.85], c: [0.3, 0.85, 1.0], spin: 1.6, energy: 0.65 },
  speaking: { a: [1.0, 0.44, 0.55], b: [1.0, 0.7, 0.4], c: [0.98, 0.5, 0.9], spin: 0.7, energy: 0.9 },
  attention: { a: [1.0, 0.76, 0.28], b: [1.0, 0.52, 0.35], c: [1.0, 0.95, 0.7], spin: 0.5, energy: 1.0 },
};

/** Per-second rate of the colour flow: about 300 ms to get most of the way there. */
export const LOOK_RATE = 3.2;

function mix(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}
function mixRgb(a: Rgb, b: Rgb, k: number): Rgb {
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
}

/** Eases `cur` toward `target` over `dtSec` seconds (frame-rate independent). */
export function approachLook(cur: OrbLook, target: OrbLook, dtSec: number, rate: number = LOOK_RATE): OrbLook {
  const k = 1 - Math.exp(-Math.max(0, dtSec) * rate);
  if (k === 0) return cur;
  return {
    a: mixRgb(cur.a, target.a, k),
    b: mixRgb(cur.b, target.b, k),
    c: mixRgb(cur.c, target.c, k),
    spin: mix(cur.spin, target.spin, k),
    energy: mix(cur.energy, target.energy, k),
  };
}
