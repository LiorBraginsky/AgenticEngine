import {
  type BodyName, HEAD, MUTE_BODY, MUTE_BODY_FROM, MUTE_HEAD, MUTE_HEAD_FROM, MUTE_TAIL, MUTE_TAIL_FROM, MUTE_TAIL_ROOT, PARTS, TYPING,
} from "./data.js";
import { Motion } from "./motion.js";
import { type Bend, bend, clamp, dome, type Line, type Map2, mix, type Pt, smooth, turn } from "./num.js";
import { Shape, toHead } from "./shape.js";
import type { Look, Piece, Stage } from "./stage.js";

const HEAD_PIECES = ["face", "feat", "over", "hair", "back", "earL", "earR", "ahoge"] as const;
const SKULL_DEPTH = 70;
const SETTLE_STEPS = 45;
const DONE = 0.998;
const MUTE_FRAMES = ["mut0", "mut1", "mut2", "mut3"] as const;
const MOVE_UNIT = 2;
const comes = (part: number): number => clamp((part - 0.36) / 0.14);
const stays = (part: number): number => clamp((0.64 - part) / 0.14);
const EAR_ROOTS = { earL: toHead(610, 390), earR: toHead(1200, 330) } as const;
const SIDES = [0, 1] as const;

interface Skull {
  readonly piece: Piece;
  readonly flat: Float32Array;
  readonly depth: Float32Array;
  readonly soft: Float32Array;
  readonly strand: Uint8Array;
  readonly hangs: boolean;
  readonly ear: "earL" | "earR" | undefined;
}

function depthOf(name: string, x: number, y: number): readonly [depth: number, soft: number] {
  const [u, v] = toHead(x, y), far = Math.hypot(x - 895, y - 240), face = dome(u, v, 5, 60, 345, 420, 185);
  switch (name) {
    case "over": return [face + 14, 0];
    case "hair": {
      const z = Math.max(dome(u, v, 0, -20, 430, 470, 235), -20);
      return [Math.max(z, Math.min(face + 22, z + 40)), clamp((far - 300) / 430) ** 1.4];
    }
    case "back": return [dome(u, v, 0, 0, 520, 520, -150), clamp((far - 280) / 520) ** 1.3];
    case "earL": return [mix(10, -70, clamp((640 - x) / 250)), 0.25 * clamp((640 - x) / 250)];
    case "earR": return [mix(10, -70, clamp((330 - y) / 300)), 0.25 * clamp((330 - y) / 300)];
    case "ahoge": {
      const q = clamp(Math.hypot(x - 897, y - 240) / 330);
      return [60 * (1 - q), 0.75 * q * q + 0.12 * q];
    }
    default: return [face, 0];
  }
}

function skullOf(piece: Piece): Skull {
  const { name, count, rest } = piece, flat = new Float32Array(count * 2), depth = new Float32Array(count), soft = new Float32Array(count), strand = new Uint8Array(count);
  const ear = name === "earL" || name === "earR" ? name : undefined;
  for (let i = 0; i < count; i++) {
    const x = rest[2 * i]!, y = rest[2 * i + 1]!;
    [flat[2 * i], flat[2 * i + 1]] = toHead(x, y);
    [depth[i], soft[i]] = depthOf(name, x, y);
    strand[i] = name === "ahoge" ? 2 : ear !== undefined ? 3 : x < 895 ? 0 : 1;
  }
  return { piece, flat, depth, soft, strand, ear, hangs: ear === undefined && name !== "ahoge" };
}

function place({ rest, pos, count }: Piece, to: Map2): void {
  for (let i = 0; i < count; i++) [pos[2 * i], pos[2 * i + 1]] = to(rest[2 * i]!, rest[2 * i + 1]!);
}
function push({ pos, count }: Piece, by: Bend, amount: number): void {
  for (let i = 0; i < count; i++) [pos[2 * i], pos[2 * i + 1]] = by(pos[2 * i]!, pos[2 * i + 1]!, amount);
}
function placed({ rest, pos, count }: Piece, [x, y]: Pt): Pt {
  let best = 0, least = Infinity;
  for (let i = 0; i < count; i++) {
    const d = (rest[2 * i]! - x) ** 2 + (rest[2 * i + 1]! - y) ** 2;
    if (d < least) {
      least = d;
      best = i;
    }
  }
  return [pos[2 * best]! + x - rest[2 * best]!, pos[2 * best + 1]! + y - rest[2 * best + 1]!];
}

const skulls = new WeakMap<Stage, readonly Skull[]>();

export class Body {
  private readonly shape: Shape;
  private readonly skulls: readonly Skull[];
  private head: Line = [];
  private asleep: Line = [];
  private upright: Line = [];
  private muted: Line = [];

  constructor(private readonly stage: Stage, private readonly m: Motion) {
    this.shape = new Shape(m);
    const made = skulls.get(stage) ?? HEAD_PIECES.map((name) => skullOf(this.piece(name)));
    skulls.set(stage, made);
    this.skulls = made;
  }

  private piece(name: string): Piece {
    const piece = this.stage.pieces.get(name);
    if (piece === undefined) throw new Error(`No piece ${name}`);
    return piece;
  }

  step(dt: number): void {
    this.m.step(dt);
    this.shape.step(dt);
  }
  rest(): void {
    this.shape.rest();
  }
  settle(): void {
    this.m.settle();
    this.shape.rest();
    for (let i = 0; i < SETTLE_STEPS; i++) this.shape.step(1 / 30);
  }

  draw(to: CanvasRenderingContext2D, size: number): void {
    const { stage, m } = this, { p } = m, covers = p.mute > 0 && !p.seated && p.body !== "doze";
    const way = covers ? p.mute * MUTE_FRAMES.length : 0, sleeps = p.body === "doze" ? p.drawn : 0, hidden = sleeps >= 1 || stays(way) === 0;
    if (!hidden) {
      if (stage.face.draw(m)) {
        stage.upload(stage.faceMap, stage.face.skin);
        stage.upload(stage.lineMap, stage.face.lines);
      }
      this.moveHead();
      this.moveBody();
    }
    const frames = covers ? this.moveMute(way, hidden) : [];
    if (p.body === "doze") this.fallAsleep(hidden);
    const effects = stage.effects.draw(m);
    if (effects) stage.upload(stage.fxMap, stage.effects.c);

    const { width, height } = to.canvas;
    stage.begin(width, height, size, m.n.offset);
    if (!hidden) this.drawFigure();
    if (sleeps > 0) this.show(this.shape.sleeper.whole, { opacity: sleeps });
    if (covers) this.show("mutT", { opacity: comes(way) });
    for (const [name, opacity] of frames) this.show(name, { opacity });
    if (covers && p.muteEye > 0) this.show("mutP", { opacity: p.muteEye });
    if (effects) stage.draw(stage.fxMap);
    stage.show(to);
  }

  private moveHead(): void {
    const { m, shape } = this, { n } = m, { t } = n, sway = m.roll.value * 130;
    for (const { piece: { rest, pos, count }, flat, depth, soft, strand, hangs, ear } of this.skulls) {
      const right = ear === "earR", root = ear === undefined ? undefined : EAR_ROOTS[ear];
      const twitch = ((right ? n.earR : n.earL) * 0.3 * Math.sin(t * 38) + 0.05 * Math.sin(t * 1.3 + (right ? 1 : 0)) - 0.05 * m.pitch.value) * (right ? 1 : -1);
      for (let i = 0; i < count; i++) {
        const w = soft[i]!;
        let u = flat[2 * i]!, v = flat[2 * i + 1]!;
        if (root !== undefined) [u, v] = turn(u, v, root[0], root[1], twitch * clamp(w * 6));
        let [x, y] = shape.head(u, v, depth[i]!);
        if (w > 0) {
          const s = shape.strands[strand[i]!]!, phase = rest[2 * i]! * 0.008 + rest[2 * i + 1]! * 0.004;
          const wave = Math.sin(t * 1.9 + phase) * 7 + Math.sin(t * 3.1 + phase * 1.7) * 3;
          x += w * (s.x + wave - (hangs ? sway : 0));
          y += w * (s.y * 0.8 + wave * 0.35);
        }
        pos[2 * i] = x;
        pos[2 * i + 1] = y;
      }
    }
  }

  private moveBody(): void {
    const { m, shape } = this, { p, n } = m, parts = PARTS[p.body];
    if (parts.tail !== undefined) place(this.piece(parts.tail), shape.tailAt(parts.tailRoot, shape.tailRoot(), p.body === "edge" && n.side < 0));
    if (p.seated) {
      this.moveSeated();
      return;
    }
    if (p.body === "doze") {
      place(this.piece(shape.sleeper.body), shape.sleeping());
      return;
    }
    const pair = p.glide === undefined ? [[p.body, p.warp] as const] : [[p.glide.a, p.glide.warpA] as const, [p.glide.b, p.glide.warpB] as const];
    for (const [body, warp] of pair) {
      const { body: trunk, front } = PARTS[body];
      place(this.piece(trunk), shape.standing(body, warp));
      if (front !== undefined) place(this.piece(front), shape.front(body, warp));
    }
  }

  private moveSeated(): void {
    const { shape } = this, { p } = this.m, now = TYPING[p.hands]!, before = TYPING[p.handsBefore]!;
    if (p.handsFade < 1) place(this.piece(before), shape.seated(p.handsBefore, p.hands, p.handsMove));
    place(this.piece(now), shape.seated(p.hands, p.handsBefore, 1 - p.handsMove));
    if (now === "wrk") for (const side of SIDES) for (let i = 0; i < 4; i++) place(this.piece(`fin${side === 0 ? "L" : "R"}${i}`), shape.finger(side, i));
    if (!p.laptop) return;
    place(this.piece("lid"), shape.lid());
    place(this.piece("deck"), shape.deck());
  }

  private moveMute(way: number, covered: boolean): readonly (readonly [name: string, opacity: number])[] {
    const { m, shape } = this, { p } = m, covering = shape.covering(), tail = this.piece("mutT");
    const step = Math.min(MUTE_FRAMES.length - 1, Math.floor(way)), part = way - step, shown: (readonly [string, number])[] = [];
    const along = (name: string, offsets: Int8Array, amount: number): void => {
      const { rest, pos, count } = this.piece(name), k = amount * MOVE_UNIT;
      for (let i = 0; i < count; i++) [pos[2 * i], pos[2 * i + 1]] = covering(rest[2 * i]! + offsets[2 * i]! * k, rest[2 * i + 1]! + offsets[2 * i + 1]! * k);
    };
    if (step > 0 && stays(part) > 0) {
      const name = MUTE_FRAMES[step - 1]!;
      along(name, this.piece(name).next!, part);
      shown.push([name, stays(part)]);
    }
    const name = MUTE_FRAMES[step]!, piece = this.piece(name);
    if (comes(part) > 0) {
      if (step === 0) place(piece, covering);
      else along(name, piece.back!, 1 - part);
      shown.push([name, comes(part)]);
    }
    if (p.muteEye > 0) place(this.piece("mutP"), covering);
    place(tail, shape.tailAt(MUTE_TAIL_ROOT, covering(...MUTE_TAIL_ROOT), false));
    if (step > 0) return shown;

    const all = (line: Line): Line => line.map(([x, y]) => covering(x, y)), down = shape.standing("mute", p.glide?.a === "mute" ? p.glide.warpA : p.glide?.b === "mute" ? p.glide.warpB : undefined);
    this.muted = [...all(MUTE_HEAD), ...all(MUTE_BODY)];
    this.upright = [
      ...MUTE_HEAD_FROM.map(([x, y]) => shape.head(...toHead(x, y), SKULL_DEPTH)),
      ...MUTE_BODY_FROM.map(([x, y]) => down(x, y)),
    ];
    const back = bend(this.muted, this.upright);
    if (comes(part) > 0) push(piece, back, 1 - part);
    const own = PARTS[p.body].tail === "speT" ? this.piece("speT") : undefined;
    if (own === undefined) push(tail, back, 1 - part);
    else {
      if (covered) place(own, shape.tailAt(PARTS[p.body].tailRoot, shape.tailRoot(), false));
      const from = MUTE_TAIL_FROM.map((q) => placed(own, q)), to = MUTE_TAIL.map((q) => placed(tail, q));
      push(tail, bend(to, from), 1 - part);
      if (!covered) push(own, bend(from, to), part);
    }
    if (!covered) {
      const forth = bend(this.upright, this.muted), names = new Set<string>(HEAD_PIECES);
      const bodies: BodyName[] = p.glide === undefined ? [p.body] : [p.body, p.glide.a, p.glide.b];
      for (const body of bodies) for (const name of [PARTS[body].body, PARTS[body].front]) if (name !== undefined) names.add(name);
      if (own === undefined && PARTS[p.body].tail !== undefined) names.add(PARTS[p.body].tail!);
      for (const name of names) push(this.piece(name), forth, part);
    }
    return shown;
  }

  private fallAsleep(covered: boolean): void {
    const { m, shape } = this, { p } = m, { sleeper } = shape, sleeping = shape.sleeping(), awake = 1 - p.fall;
    if (p.fall > 0) {
      this.head = HEAD.map(([x, y]) => shape.head(...toHead(x, y), SKULL_DEPTH));
      this.asleep = sleeper.head.map(([x, y]) => sleeping(x, y));
      if (!covered) {
        const fall = bend(this.head, this.asleep);
        for (const { piece } of this.skulls) push(piece, fall, p.fall);
      }
    }
    if (p.drawn <= 0) return;
    const whole = this.piece(sleeper.whole);
    if (awake <= 1 - DONE) {
      place(whole, sleeping);
      return;
    }
    const rise = bend(this.asleep, this.head, sleeper.still.map(([x, y]) => sleeping(x, y)));
    place(whole, (x, y) => {
      const q = sleeping(x, y), w = awake * (1 - smooth(1260, 1400, y));
      return w > 0 ? rise(q[0], q[1], w) : q;
    });
  }

  private show(name: string, look: Look = {}): void {
    const [x, y] = this.shape.whole, [dx, dy] = look.shift ?? [0, 0];
    this.stage.draw(this.piece(name), { ...look, shift: [x + dx, y + dy] });
  }

  private drawFigure(): void {
    const { stage, m } = this, { p, n } = m, { glide } = p, parts = PARTS[p.body];
    const light = p.seated ? m.glow.value * (0.92 + 0.08 * Math.sin(n.t * 7)) : 0, near = { glow: light * 0.08 }, head = { glow: light * 0.3 };
    if (parts.tail !== undefined) this.show(parts.tail);
    if (p.seated) this.drawSeated(near);
    else {
      if (parts.hairBehind !== true) this.show("back");
      if (glide === undefined) this.show(p.body === "doze" ? this.shape.sleeper.body : parts.body);
      else this.both(PARTS[glide.a].body, PARTS[glide.b].body, glide.fade);
    }
    if (p.seated || parts.hairBehind === true) this.show("back", head);

    stage.mask("write");
    this.show("face", { ...head, cut: 0.5 });
    stage.mask("inside");
    this.show("hair", { shift: [5 - 6 * m.yaw.value, 13], flat: [0.91, 0.55, 0.47, 0.72] });
    this.show("feat", head);
    stage.mask("off");
    this.show("hair", head);
    this.show("over");
    this.show("earL", head);
    this.show("earR");
    this.show("ahoge");
    if (glide !== undefined) this.both(PARTS[glide.a].front, PARTS[glide.b].front, glide.fade);
    else if (parts.front !== undefined) this.show(parts.front);
    if (p.seated && p.laptop) this.show("lid", near);
  }

  private both(a: string | undefined, b: string | undefined, fade: number): void {
    if (a !== undefined && fade < 1) this.show(a, { opacity: clamp(2 - 2 * fade) });
    if (b !== undefined && fade > 0) this.show(b, { opacity: clamp(2 * fade) });
  }

  private drawSeated(near: Look): void {
    const { p } = this.m, now = TYPING[p.hands]!, before = TYPING[p.handsBefore]!, fading = p.handsFade < 1;
    const deck = p.laptop && (now === "seaU" || (fading && before === "seaU"));
    if (fading) this.show(before, near);
    if (deck && now !== "seaU") this.show("deck", near);
    this.show(now, { ...near, opacity: p.handsFade });
    if (deck && now === "seaU") this.show("deck", near);
    if (now === "wrk") for (const side of ["L", "R"]) for (let i = 0; i < 4; i++) this.show(`fin${side}${i}`, { ...near, opacity: p.handsFade });
  }
}
