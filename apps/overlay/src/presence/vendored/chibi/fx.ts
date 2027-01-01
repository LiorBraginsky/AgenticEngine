import type { Motion } from "./motion.js";
import { clamp, smooth } from "./num.js";
import type { Spark } from "./puppet.js";

export const FX_BOX = [0, 0, 2048, 2048] as const;
export const FX_SIZE = [512, 512] as const;
const INK = "#2a1d22";
const CREAM = "#fff6ec";
const ZED = "M-.45-.5L.45-.5L-.45.5L.45.5";

export class Effects {
  private zed: Path2D | undefined;

  constructor(readonly c: CanvasRenderingContext2D) {}

  draw(m: Motion): boolean {
    const { p, n, sparks } = m;
    if (sparks.length === 0 && !p.dots && !p.snore) return false;
    const { c } = this;
    c.setTransform(FX_SIZE[0] / FX_BOX[2], 0, 0, FX_SIZE[1] / FX_BOX[3], 0, 0);
    c.clearRect(0, 0, FX_BOX[2], FX_BOX[3]);
    c.lineCap = c.lineJoin = "round";
    if (p.dots) this.dots(n.t);
    if (p.snore) this.snore(n.t, n.left === 1);
    this.fly(sparks, n.t);
    return true;
  }

  private blob(x: number, y: number, rx: number, ry: number, color: string): void {
    this.c.fillStyle = color;
    this.c.beginPath();
    this.c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    this.c.fill();
  }

  private dots(t: number): void {
    for (let i = 0; i < 3; i++) {
      const u = (t * 1.1 - i * 0.17) % 1.25, x = 1500 + i * 78, y = 170 - i * 14 - Math.max(0, Math.sin(clamp(u / 0.5) * Math.PI)) * 46;
      this.blob(x, y, 30, 30, INK);
      this.blob(x, y, 22, 22, CREAM);
    }
  }

  private snore(t: number, left: boolean): void {
    const { c } = this, zed = (this.zed ??= new Path2D(ZED));
    for (let i = 0; i < 3; i++) {
      const u = (t * 0.36 + i / 3) % 1, size = 34 + u * 58, x = 940 - u * 190 + Math.sin(u * 7) * 24;
      c.save();
      c.globalAlpha = smooth(0, 0.15, u) * (1 - smooth(0.75, 1, u));
      c.translate(left ? 2060 - x : x, 600 - u * 420);
      c.rotate(-0.18 + 0.2 * Math.sin(u * 6));
      c.scale(size, size);
      for (const [width, color] of [[26, INK], [12, CREAM]] as const) {
        c.lineWidth = width / size;
        c.strokeStyle = color;
        c.stroke(zed);
      }
      c.restore();
    }
  }

  private fly(sparks: readonly Spark[], t: number): void {
    const { c } = this, puffs: (readonly [x: number, y: number, r: number, age: number])[] = [];
    for (const f of sparks) {
      const q = t - f.born, a = q / f.life;
      if (a < 0) continue;
      if (f.kind === "puff") {
        const e = 1 - (1 - a) ** 3;
        puffs.push([f.x + f.vx * e, f.y - f.vy * e, Math.max(0, f.size * (0.45 + 0.75 * e) * (1 - smooth(0.55, 1, a))), a]);
        continue;
      }
      c.beginPath();
      if (f.kind === "spark") {
        const x = f.x + f.vx * q, y = f.y + f.vy * q + 700 * q * q;
        c.strokeStyle = `rgba(120,240,255,${1 - a})`;
        c.lineWidth = 7 * (1 - a) + 1;
        c.moveTo(x, y);
        c.lineTo(x - f.vx * 0.03, y - (f.vy + 1400 * q) * 0.03);
      } else {
        c.strokeStyle = `rgba(255,255,255,${0.85 * (1 - a)})`;
        c.lineWidth = f.width * (1 - a);
        if (f.kind === "dash") {
          c.moveTo(f.x - f.size * a * 0.6, f.y);
          c.lineTo(f.x - f.size * (0.3 + 0.7 * a), f.y);
        } else {
          c.moveTo(f.x, f.y - f.size * a);
          c.lineTo(f.x, f.y + f.size * (1 - a));
        }
      }
      c.stroke();
    }
    for (const [x, y, r, a] of puffs) this.blob(x, y, r + 5 * (1 - a), r * 0.86 + 5 * (1 - a), "#4a3d42");
    for (const [x, y, r] of puffs) this.blob(x, y, r, r * 0.86, "#d9ccc6");
    for (const [x, y, r] of puffs) this.blob(x - r * 0.1, y - r * 0.16, r * 0.82, r * 0.66, "#fbf4ee");
  }
}
