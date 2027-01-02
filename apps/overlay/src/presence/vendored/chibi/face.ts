import type { Motion } from "./motion.js";
import { clamp, curve, heightAt, type Line, mix, type Pt, smooth } from "./num.js";

export const FACE_BOX = [630, 470, 660, 440] as const;
export const FACE_SIZE = [288, 192] as const;

interface Iris {
  readonly picture: HTMLCanvasElement;
  readonly box: readonly [x: number, y: number, w: number, h: number];
}
interface Eye {
  readonly middle: Pt;
  readonly pupil: Pt;
  readonly shine: Pt;
  readonly size: number;
  readonly reach: number;
  readonly radii: Pt;
  readonly upper: Line;
  readonly white: Line;
  readonly top: Line;
  readonly end?: Pt;
  readonly under: Line;
  readonly wing: Line;
  readonly spikes: readonly Line[];
  readonly creases: readonly Line[];
  readonly lash: Pt;
}

const EYES: readonly Eye[] = [
  {
    middle: [835.5, 764], pupil: [847, 757], shine: [841, 747], size: 1, reach: 18, radii: [51, 51], lash: [800, 690],
    upper: [[712, 787], [745, 776], [782, 762], [830, 744], [886, 727]],
    white: [[712, 789], [725, 808], [745, 826], [767, 833], [790, 832], [820, 821], [850, 807], [876, 792], [888, 768]],
    top: [[656, 787], [692, 765], [730, 753], [790, 734], [850, 714], [880, 706]],
    end: [892, 722],
    under: [[882, 731], [830, 746], [782, 764], [745, 777], [712, 788]],
    wing: [[722, 806], [740, 824], [757, 832], [735, 828], [712, 812], [692, 790]],
    spikes: [[[772, 832], [758, 846]], [[788, 832], [776, 848]], [[806, 827], [797, 840]]],
    creases: [[[755, 737], [800, 722], [852, 708]], [[752, 697], [775, 684], [812, 676]]],
  },
  {
    middle: [1121.5, 664], pupil: [1118, 663], shine: [1111, 651], size: 1.15, reach: 21, radii: [62, 58], lash: [1120, 1235],
    upper: [[1018, 672], [1060, 657], [1100, 643], [1150, 627], [1204, 612]],
    white: [[1018, 676], [1032, 700], [1050, 716], [1072, 724], [1100, 723], [1150, 713], [1186, 698], [1204, 664]],
    top: [[999, 664], [1050, 640], [1120, 617], [1200, 592], [1252, 586]],
    under: [[1204, 615], [1150, 629], [1100, 644], [1060, 658], [1030, 668], [1000, 682]],
    wing: [[1230, 608], [1219, 645], [1199, 690], [1206, 650]],
    spikes: [[[1168, 708], [1186, 714]], [[1178, 703], [1192, 705]]],
    creases: [[[998, 652], [1060, 630], [1122, 606]], [[990, 620], [1010, 600], [1064, 583]]],
  },
];
const BROWS: readonly Line[] = [
  [[676, 660], [715, 612], [745, 592], [768, 584], [790, 588]],
  [[950, 523], [966, 505], [992, 495], [1040, 492], [1100, 498]],
];
const GRIN_TOP: Line = [[957, 851], [1010, 824], [1066, 786]];
const GRIN: Line = [[1066, 786], [1076, 789], [1076, 812], [1056, 848], [1018, 871], [982, 868], [957, 851]];
const INK = "#1c1014";
const INSIDE = "#8c3038";
const TONGUE = "#fb9a92";
const BROW_STEPS = 24;
const FINE = 100;

export class Face {
  private shown = "";

  constructor(readonly skin: CanvasRenderingContext2D, readonly lines: CanvasRenderingContext2D, private readonly irises: readonly Iris[]) {}

  draw(m: Motion): boolean {
    const { p } = m, look = [p.lid, m.gazeX.value, m.gazeY.value, m.brow.value, m.mouth.value, m.talk.value, m.n.tongueOut].map((v) => Math.round(v * FINE) / FINE);
    const key = [...look, p.pout, p.talking].join();
    if (key === this.shown) return false;
    this.shown = key;
    const [lid, x, y, brow, mouth, talk, tongue] = look as [number, number, number, number, number, number, number];
    for (const c of [this.skin, this.lines]) {
      const sx = FACE_SIZE[0] / FACE_BOX[2], sy = FACE_SIZE[1] / FACE_BOX[3];
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, ...FACE_SIZE);
      c.setTransform(sx, 0, 0, sy, -FACE_BOX[0] * sx, -FACE_BOX[1] * sy);
      c.lineCap = c.lineJoin = "round";
    }
    EYES.forEach((eye, i) => this.eye(eye, this.irises[i]!, lid, x, y));
    BROWS.forEach((line, i) => this.brow(line, i, brow));
    this.mouth(p.talking ? "talk" : p.pout ? "pout" : mouth > 0.12 ? "grin" : "line", clamp(mouth, 0, 1.25), talk, tongue);
    return true;
  }

  private eye(e: Eye, iris: Iris, lid: number, gazeX: number, gazeY: number): void {
    const from = e.upper[0]![0], to = e.upper[e.upper.length - 1]![0], wide = Math.max(0, lid - 1);
    const drop = (x: number): number => (heightAt(e.white, x) - 4 - heightAt(e.upper, x)) * (1 - lid) - wide * 34 * Math.sin(Math.PI * clamp((x - from) / (to - from)));
    const moved = (line: Line, part = 1, down = 0): Line => line.map(([x, y]) => [x, y + drop(x) * part + down]);
    if (lid > 0.1) this.ball(e, iris, moved, gazeX * e.reach, gazeY * 12 - wide * 16);
    const c = this.skin;
    c.globalAlpha = smooth(0.35, 0.95, lid) * (1 - smooth(1.05, 1.25, lid));
    c.strokeStyle = "#8f2f35";
    c.lineWidth = 2.4;
    for (const line of e.creases) {
      c.beginPath();
      curve(c, moved(line, 0.25));
      c.stroke();
    }
    c.globalAlpha = 1;

    const o = this.lines, thick = mix(0.62, 1, clamp(lid)), under = moved(e.under);
    const top: Line = e.top.map(([x, y]) => [x, mix(heightAt(e.upper, x), y, thick) + drop(x)]);
    const wing: Line = e.wing.map(([x, y]) => [x, mix(heightAt(e.upper, x) + drop(x) + 2, y + drop(x) * 0.25, smooth(0.1, 0.8, lid))]);
    const shade = o.createLinearGradient(e.lash[0], 0, e.lash[1], 0);
    shade.addColorStop(0, "#150f12");
    shade.addColorStop(0.6, "#1a0f12");
    shade.addColorStop(1, "#43181a");
    o.fillStyle = shade;
    o.beginPath();
    curve(o, top);
    if (e.end === undefined) {
      curve(o, [top[4]!, ...wing], false);
      curve(o, under, false);
    } else {
      o.lineTo(e.end[0], e.end[1] + drop(e.end[0]));
      curve(o, under, false);
      curve(o, [under[4]!, ...wing], false);
    }
    o.closePath();
    o.fill();
  }

  private ball(e: Eye, { picture, box: [x, y, w, h] }: Iris, moved: (line: Line, part?: number, down?: number) => Line, dx: number, dy: number): void {
    const c = this.skin;
    const oval = (cx: number, cy: number, rx: number, ry: number, color: string, turned = 0): void => {
      c.fillStyle = color;
      c.beginPath();
      c.ellipse(cx, cy, rx, ry, turned, 0, Math.PI * 2);
      c.fill();
    };
    c.save();
    c.beginPath();
    curve(c, moved(e.upper));
    curve(c, [...e.white].reverse(), false);
    c.closePath();
    c.clip();
    c.fillStyle = "#fdf6f6";
    c.fillRect(...FACE_BOX);
    c.drawImage(picture, x + dx, y + dy, w, h);
    c.strokeStyle = "#1b0f10";
    c.lineWidth = 8;
    c.beginPath();
    c.ellipse(e.middle[0] + dx, e.middle[1] + dy, e.radii[0], e.radii[1], -0.31, 0, Math.PI * 2);
    c.stroke();
    c.save();
    c.translate(e.pupil[0] + dx * 1.08, e.pupil[1] + dy * 1.08);
    c.rotate(-0.12);
    oval(0, 0, 14 * e.size, 22 * e.size, "#21100f");
    oval(1, 1, 6.5 * e.size, 17 * e.size, "#e8811c");
    oval(0, -6, 8 * e.size, 13 * e.size, "#21100f");
    c.restore();
    c.fillStyle = "rgba(70,40,60,.28)";
    c.beginPath();
    curve(c, moved(e.upper, 1, 17));
    c.lineTo(1300, 400);
    c.lineTo(600, 400);
    c.closePath();
    c.fill();
    oval(e.shine[0] + dx * 0.9, e.shine[1] + dy * 0.9 + 3, 10, 9, "#fff", -0.2);
    c.restore();
    c.strokeStyle = INK;
    c.lineWidth = 3.2;
    c.beginPath();
    curve(c, e.white.slice(e.end === undefined ? 2 : 3));
    c.stroke();
    c.strokeStyle = "#4a1a1c";
    c.lineWidth = 3;
    c.beginPath();
    for (const [a, b] of e.spikes) {
      c.moveTo(...a!);
      c.lineTo(...b!);
    }
    c.stroke();
  }

  private brow(line: Line, side: number, height: number): void {
    const up = height * (side === 1 ? 1 : 0.8) * -14, frown = 16 * Math.max(0, -height * (side === 1 ? 1 : 0.8));
    const p: Line = line.map(([x, y], i) => [x, y + up + (side === 1 ? 1 - i / 4 : i / 4) * frown]);
    const o = this.lines, above: Pt[] = [], below: Pt[] = [];
    for (let i = 0; i <= BROW_STEPS; i++) {
      const f = i / BROW_STEPS, j = Math.min(3, Math.floor(f * 4)), q = f * 4 - j;
      const a = p[Math.max(0, j - 1)]!, b = p[j]!, d = p[j + 1]!, e = p[Math.min(4, j + 2)]!;
      const on = (k: 0 | 1): number => 0.5 * (2 * b[k] + (d[k] - a[k]) * q + (2 * a[k] - 5 * b[k] + 4 * d[k] - e[k]) * q * q + (3 * b[k] - a[k] - 3 * d[k] + e[k]) * q ** 3);
      const half = 3.12 * Math.sin(Math.PI * clamp(f * 0.9 + 0.06)) ** 0.7;
      above.push([on(0), on(1) - half]);
      below.push([on(0), on(1) + half]);
    }
    o.fillStyle = "#1b1519";
    o.beginPath();
    for (const q of [...above, ...below.reverse()]) o.lineTo(...q);
    o.fill();
  }

  private mouth(kind: "talk" | "pout" | "grin" | "line", open: number, loud: number, tongue: number): void {
    const c = this.skin;
    c.fillStyle = "#3a1a1c";
    c.beginPath();
    c.arc(926, 792, 2.3, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = INK;
    c.lineWidth = 4.6;
    const hole = (outline: () => void, inside: () => void): void => {
      outline();
      c.fillStyle = INSIDE;
      c.fill();
      c.save();
      c.clip();
      inside();
      c.restore();
      outline();
      c.stroke();
    };
    const oval = (x: number, y: number, rx: number, ry: number, color: string, turned = 0): void => {
      c.fillStyle = color;
      c.beginPath();
      c.ellipse(x, y, rx, ry, turned, 0, Math.PI * 2);
      c.fill();
    };
    if (kind === "talk") {
      const a = clamp(loud, 0.03, 1.1), w = mix(50, 40, clamp(a * 1.1)), h = 8 + 66 * a;
      c.save();
      c.translate(1016, 818);
      c.rotate(-0.33);
      hole(() => {
        c.beginPath();
        c.moveTo(-w, 0);
        c.bezierCurveTo(-w * 0.6, -9, w * 0.6, -9, w, 0);
        c.bezierCurveTo(w * 1.05, h * 1.2, -w * 1.05, h * 1.2, -w, 0);
        c.closePath();
      }, () => {
        oval(4, h * 0.95, w * 0.8, h * 0.5, TONGUE);
        if (h > 26) oval(0, -6, w * 0.86, 13, "#fff");
      });
      c.restore();
    } else if (kind === "pout") {
      c.beginPath();
      curve(c, [[972, 846], [990, 828], [1014, 820], [1040, 822]]);
      c.stroke();
      c.lineWidth = 3.5;
      c.beginPath();
      curve(c, [[1046, 800], [1038, 818], [1046, 838]]);
      c.stroke();
    } else if (kind === "grin") {
      const part = clamp(open), fit = (line: Line): Line => line.map(([x, y]) => {
        const top = heightAt(GRIN_TOP, x);
        return [1016 + (x - 1016) * mix(0.72, 1, part), top + (y - top) * open];
      });
      hole(() => {
        c.beginPath();
        curve(c, fit(GRIN_TOP));
        curve(c, fit(GRIN), false);
        c.closePath();
      }, () => oval(1030, mix(828, 842, part), 60, mix(18, 44, part), TONGUE, -0.5));
    } else {
      if (tongue > 0.05) this.tongue(tongue);
      c.strokeStyle = INK;
      c.lineWidth = 4.6;
      c.beginPath();
      curve(c, [[962, 850], [985, 856], [1020, 842], [1058, 812]]);
      c.stroke();
    }
  }

  private tongue(out: number): void {
    const c = this.skin;
    c.save();
    c.translate(1022, 838);
    c.rotate(-0.35);
    c.beginPath();
    c.moveTo(-19, -4);
    c.bezierCurveTo(-21, 34 * out, 19, 36 * out, 20, -4);
    c.closePath();
    c.fillStyle = "#fb8f8a";
    c.fill();
    c.lineWidth = 4;
    c.stroke();
    c.lineWidth = 2;
    c.strokeStyle = "#c45a5c";
    c.beginPath();
    c.moveTo(0, 2);
    c.lineTo(1, 15 * out);
    c.stroke();
    c.restore();
  }
}
