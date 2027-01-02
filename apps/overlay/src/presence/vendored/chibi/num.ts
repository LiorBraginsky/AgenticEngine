export type Pt = readonly [x: number, y: number];
export type Line = readonly Pt[];
export type Map2 = (x: number, y: number) => Pt;
export type Bend = (x: number, y: number, amount: number) => Pt;

export const DEG = Math.PI / 180;
const SUB_STEP_S = 0.008;

export const clamp = (x: number, low = 0, high = 1): number => (x < low ? low : x > high ? high : x);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (from: number, to: number, x: number): number => {
  const t = clamp((x - from) / (to - from));
  return t * t * (3 - 2 * t);
};
export const ease = (rate: number, dt: number): number => 1 - Math.exp(-dt * rate);
export const dome = (u: number, v: number, cu: number, cv: number, ru: number, rv: number, height: number): number =>
  height * Math.max(-0.35, 1 - ((u - cu) / ru) ** 2 - ((v - cv) / rv) ** 2);
export const turn = (x: number, y: number, cx: number, cy: number, angle: number): Pt => {
  const c = Math.cos(angle), s = Math.sin(angle), dx = x - cx, dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
};

export class Spring {
  value: number;
  target: number;
  speed = 0;
  constructor(value: number, private readonly stiffness: number, private readonly damping: number) {
    this.value = value;
    this.target = value;
  }
  step(dt: number): void {
    const n = Math.max(1, Math.ceil(dt / SUB_STEP_S)), h = dt / n;
    for (let i = 0; i < n; i++) {
      this.speed += ((this.target - this.value) * this.stiffness - this.speed * this.damping) * h;
      this.value += this.speed * h;
    }
  }
  rest(): void {
    this.value = this.target;
    this.speed = 0;
  }
}

const FARTHEST = 150;

export class Follower {
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  px = NaN;
  py = NaN;
  constructor(private readonly stiffness: number, private readonly damping: number) {}
  step([px, py]: Pt, dt: number): void {
    if (Number.isNaN(this.px)) this.rest([px, py]);
    const n = Math.max(1, Math.ceil(dt / SUB_STEP_S)), h = dt / n, sx = this.px, sy = this.py;
    for (let i = 1; i <= n; i++) {
      this.x -= (px - sx) / n;
      this.y -= (py - sy) / n;
      this.vx += (-this.stiffness * this.x - this.damping * this.vx) * h;
      this.vy += (-this.stiffness * this.y - this.damping * this.vy) * h;
      this.x += this.vx * h;
      this.y += this.vy * h;
    }
    this.px = px;
    this.py = py;
    const far = Math.hypot(this.x, this.y);
    if (far > FARTHEST) {
      this.x *= FARTHEST / far;
      this.y *= FARTHEST / far;
    }
  }
  rest([px, py]: Pt): void {
    this.x = this.y = this.vx = this.vy = 0;
    this.px = px;
    this.py = py;
  }
}

export const heightAt = (line: Line, x: number): number => {
  let before = line[0]!;
  if (x <= before[0]) return before[1];
  for (const p of line) {
    if (x <= p[0]) return mix(before[1], p[1], (x - before[0]) / (p[0] - before[0] || 1));
    before = p;
  }
  return before[1];
};

export function curve(c: CanvasRenderingContext2D, line: Line, start = true): void {
  if (start) c.moveTo(...line[0]!);
  else c.lineTo(...line[0]!);
  for (let i = 0; i < line.length - 1; i++) {
    const b = line[i]!, d = line[i + 1]!, a = line[i - 1] ?? b, e = line[i + 2] ?? d;
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  }
}

export function bend(from: Line, to: Line, still: Line = []): Bend {
  const n = from.length;
  let mx = 0, my = 0, mu = 0, mv = 0;
  from.forEach((p, i) => {
    mx += p[0] / n;
    my += p[1] / n;
    mu += (to[i]![0] - p[0]) / n;
    mv += (to[i]![1] - p[1]) / n;
  });
  let xx = 0, xy = 0, yy = 0, ux = 0, uy = 0, vx = 0, vy = 0;
  from.forEach((p, i) => {
    const x = p[0] - mx, y = p[1] - my, u = to[i]![0] - p[0] - mu, v = to[i]![1] - p[1] - mv;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    ux += u * x;
    uy += u * y;
    vx += v * x;
    vy += v * y;
  });
  const det = xx * yy - xy * xy;
  const a = (ux * yy - uy * xy) / det, b = (uy * xx - ux * xy) / det, c = (vx * yy - vy * xy) / det, d = (vy * xx - vx * xy) / det;
  const whole: Map2 = (x, y) => [mu + a * (x - mx) + b * (y - my), mv + c * (x - mx) + d * (y - my)];
  const rest = (p: Pt, goal: Pt): readonly [number, number, number, number] => {
    const q = whole(...p);
    return [p[0], p[1], goal[0] - p[0] - q[0], goal[1] - p[1] - q[1]];
  };
  const pulls = [...from.map((p, i) => rest(p, to[i]!)), ...still.map((p) => rest(p, p))];
  return (x, y, amount) => {
    const q = whole(x, y);
    let sum = 0, sx = 0, sy = 0;
    for (const r of pulls) {
      const far = (x - r[0]) ** 2 + (y - r[1]) ** 2 + 900, k = 1 / (far * Math.sqrt(far));
      sum += k;
      sx += k * r[2];
      sy += k * r[3];
    }
    return [x + (q[0] + sx / sum) * amount, y + (q[1] + sy / sum) * amount];
  };
}
