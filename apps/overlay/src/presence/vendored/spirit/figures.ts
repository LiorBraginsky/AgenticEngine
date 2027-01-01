import { TAU } from "./num.js";
import type { FigureName } from "./types.js";

type Point = [number, number, number];
export interface Figure {
  readonly color: string;
  readonly spin: number;
  readonly flat?: boolean;
  readonly tilt?: number;
  at(u: number, i: number, n: number, t: number): Point;
}

const { cos, sin } = Math;

function along(points: readonly Point[], edges: readonly (readonly [number, number])[]): (u: number) => Point {
  const lines = edges.map(([a, b]) => {
    const from = points[a]!;
    const to = points[b]!;
    return { from, to, length: Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) };
  });
  const total = lines.reduce((sum, l) => sum + l.length, 0);
  return (u) => {
    let left = u * total;
    let k = 0;
    while (k < lines.length - 1 && left > lines[k]!.length) left -= lines[k++]!.length;
    const { from, to, length } = lines[k]!;
    const f = left / length;
    return [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f, from[2] + (to[2] - from[2]) * f];
  };
}

const q = 0.57;
const cube = along(
  [[-q, -q, -q], [q, -q, -q], [q, q, -q], [-q, q, -q], [-q, -q, q], [q, -q, q], [q, q, q], [-q, q, q]],
  [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]],
);
const six = [0, 1, 2, 3, 4, 5];
const crystal = along(
  [[0, 1, 0], [0, -1, 0], ...six.map((i): Point => [cos((i * TAU) / 6) * 0.58, 0.12, sin((i * TAU) / 6) * 0.58])],
  [
    ...six.map((i) => [0, i + 2] as const),
    ...six.map((i) => [1, i + 2] as const),
    ...six.map((i) => [i + 2, ((i + 1) % 6) + 2] as const),
  ],
);
const ten = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const star = along(
  ten.map((i): Point => {
    const a = (i * TAU) / 10 + TAU / 4;
    const r = i % 2 ? 0.42 : 0.98;
    return [cos(a) * r, sin(a) * r, 0];
  }),
  ten.map((i) => [i, (i + 1) % 10] as const),
);

export const FIGURES: Readonly<Record<FigureName, Figure>> = {
  star: {
    color: "#ffb63d", spin: 0,
    at(u, i) {
      const p = star(u);
      p[2] = i % 2 ? 0.16 : -0.16;
      return p;
    },
  },
  crystal: { color: "#55c8ff", spin: 1, at: crystal },
  flower: {
    color: "#ff7f9f", spin: 0,
    at(u, i) {
      if (i % 6 === 0) return [cos(u * TAU * 3) * 0.16, sin(u * TAU * 3) * 0.16, 0.28];
      const a = u * TAU;
      const r = 0.25 + 0.75 * Math.abs(cos(a * 2.5));
      return [cos(a) * r, sin(a) * r, 0.3 * r * r - 0.1];
    },
  },
  galaxy: {
    color: "#a07dff", spin: 1.6, flat: true,
    at(u, i) {
      const r = 0.08 + 0.92 * Math.sqrt(u);
      const a = ((i % 3) * TAU) / 3 + r * 4.6;
      return [cos(a) * r, 0.1 * sin(i * 7.3) * (1 - r), sin(a) * r];
    },
  },
  knot: {
    color: "#3fe0a4", spin: 0.8,
    at(u) {
      const a = u * TAU;
      return [(sin(a) + 2 * sin(2 * a)) * 0.33, (cos(a) - 2 * cos(2 * a)) * 0.33, -sin(3 * a) * 0.33];
    },
  },
  butterfly: {
    color: "#ff964a", spin: 0,
    at(u, _i, _n, t) {
      const a = u * TAU;
      const r = (Math.exp(sin(a)) - 2 * cos(4 * a) + sin((2 * a - Math.PI) / 24) ** 5) * 0.27;
      const x = cos(a) * r;
      const open = 0.72 + 0.28 * sin(t * 6);
      return [x * (0.35 + 0.65 * open), sin(a) * r - 0.12, Math.abs(x) * (1 - open) * 0.9];
    },
  },
  cube: { color: "#6aaeff", spin: 1, at: cube },
  planet: {
    color: "#ffd27a", spin: 0.9, tilt: 0.35,
    at(u, i) {
      if (i % 5 < 2) {
        const r = i % 5 ? 1 : 0.88;
        return [cos(u * TAU * 2) * r, 0, sin(u * TAU * 2) * r];
      }
      const y = 1 - 2 * u;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.39996;
      return [cos(a) * r * 0.55, y * 0.55, sin(a) * r * 0.55];
    },
  },
  helix: {
    color: "#4fe3cf", spin: 1.4,
    at(u, i) {
      const y = (u * 2 - 1) * 0.86;
      if (i % 7 === 0) {
        const rung = Math.round(y * 5) / 5;
        const f = ((i / 7) % 5) / 2 - 1;
        return [cos(rung * 5) * 0.5 * f, rung, sin(rung * 5) * 0.5 * f];
      }
      const a = y * 5 + (i % 2 ? Math.PI : 0);
      return [cos(a) * 0.5, y, sin(a) * 0.5];
    },
  },
};
