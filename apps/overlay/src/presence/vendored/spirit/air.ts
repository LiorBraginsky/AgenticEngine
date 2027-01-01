import {
  type Bone, BufferAttribute, BufferGeometry, type Color, DoubleSide, type Group, type Matrix4, Mesh, PlaneGeometry, Points,
  type Scene, ShaderMaterial, Vector3,
} from "three";
import {
  BUTTERFLY_FRAGMENT, BUTTERFLY_VERTEX, FLY_FRAGMENT, FLY_VERTEX, MOTE_VERTEX, WISP_FRAGMENT, WISP_VERTEX,
} from "./airglsl.js";
import { DOT_VERTEX, DUST_FRAGMENT } from "./glsl.js";
import { Dots, GLOW } from "./light.js";
import type { Motion } from "./motion.js";
import { chase, clamp, ease, lerp, TAU } from "./num.js";
import type { Tuning } from "./types.js";

const { sin, cos } = Math;
const WISPS = 4;
const WISP_STEPS = 72;
const WISP_LANES = 6;
const MOTES = 150;
const DUST = 40;
const FIREFLIES = 6;
const BUTTERFLIES = 4;
const IDEAS = [{ pace: 1.3, phase: 6, size: 17 }, { pace: -1, phase: 7, size: 11 }] as const;
const VISITS = [
  { every: 27, stay: 16, from: 12, side: 1, size: 0.062, rest: true },
  { every: 43, stay: 12, from: 19, side: -1, size: 0.05, rest: false },
  { every: 31, stay: 14, from: 3, side: -1, size: 0.055, rest: false },
  { every: 37, stay: 13, from: 27, side: 1, size: 0.047, rest: false },
] as const;
const REST_PLACES = [
  { bone: "sprout", at: [0.035, 0.05, 0.012] },
  { bone: "hood1", at: [-0.06, 0.055, 0.05] },
  { bone: "sprout", at: [-0.03, 0.035, 0.012] },
] as const;
const BUTTERFLY_REST = { bone: "sprout", at: [0.02, 0.066, 0.03] } as const;

interface Mote {
  age: number;
  life: number;
  size: number;
  readonly p: Vector3;
  readonly v: Vector3;
}

export class Air {
  private readonly own = { time: { value: 0 }, power: { value: 0 }, busy: { value: 0 }, px: { value: 1 }, col: { value: null as unknown as Color } };
  private readonly wisps: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly motes: Points<BufferGeometry, ShaderMaterial>;
  private readonly flies: Points<BufferGeometry, ShaderMaterial>;
  private readonly flyAt = new Float32Array(FIREFLIES * 3);
  private readonly flyLook = new Float32Array(FIREFLIES * 3);
  private readonly wings: readonly Mesh<PlaneGeometry, ShaderMaterial>[];
  private readonly beats = VISITS.map((_, i) => i * 1.7);
  private readonly dust: Dots;
  private readonly all: Mote[] = Array.from({ length: DUST }, () => ({ age: 9, life: 0, size: 1, p: new Vector3(), v: new Vector3() }));
  private debt = 0;
  private ideas = 0;
  private readonly v = new Vector3();
  private readonly w = new Vector3();

  constructor(private readonly bones: Record<string, Bone>, scene: Scene, body: Group, color: Color) {
    this.own.col.value = color;
    const uniforms = this.own;
    this.wisps = new Mesh(ribbons(), new ShaderMaterial({ uniforms, vertexShader: WISP_VERTEX, fragmentShader: WISP_FRAGMENT, side: DoubleSide, ...GLOW }));
    this.motes = new Points(seeds(), new ShaderMaterial({ uniforms, vertexShader: MOTE_VERTEX, fragmentShader: DUST_FRAGMENT, ...GLOW }));
    const flies = new BufferGeometry();
    flies.setAttribute("position", new BufferAttribute(this.flyAt, 3));
    flies.setAttribute("k", new BufferAttribute(this.flyLook, 3));
    this.flies = new Points(flies, new ShaderMaterial({ uniforms, vertexShader: FLY_VERTEX, fragmentShader: FLY_FRAGMENT, ...GLOW }));
    this.wings = VISITS.map(() => {
      const own = { col: { value: color }, a: { value: 0 }, flap: { value: 0 } };
      return new Mesh(new PlaneGeometry(2, 2, 2, 1), new ShaderMaterial({ uniforms: own, vertexShader: BUTTERFLY_VERTEX, fragmentShader: BUTTERFLY_FRAGMENT, side: DoubleSide, ...GLOW }));
    });
    this.dust = new Dots(DUST + IDEAS.length, DOT_VERTEX, DUST_FRAGMENT, color, 4, true);
    body.add(this.wisps, this.motes);
    scene.add(this.flies, this.dust.points, ...this.wings);
    for (const o of [this.wisps, this.motes, this.flies, ...this.wings]) {
      o.frustumCulled = false;
      o.renderOrder = 4;
    }
  }

  setPx(px: number): void {
    this.own.px.value = px;
    this.dust.points.material.uniforms.px!.value = px;
  }

  burst(from: Vector3): void {
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU + Math.random() * 0.3;
      const speed = 0.14 + Math.random() * 0.2;
      this.emit(from, cos(a) * speed, sin(a) * speed, 0.05, 0.6 + Math.random() * 0.7);
    }
  }

  step(dt: number, m: Motion, body: Matrix4, look: Tuning, busy: number): void {
    const { t } = m;
    const settled = m.flying < 0.2;
    const mood = m.state === "speaking" ? 1 + 0.5 * m.voice : m.state === "idle" ? 0.8 : 0.95;
    this.own.time.value = t;
    this.own.busy.value = busy;
    this.own.power.value += (mood * look.magic * (1 - 0.75 * m.flying) - this.own.power.value) * chase(3, dt);
    this.wisps.visible = this.motes.visible = look.magic > 0.01;
    this.stepFlies(m, body, look.fireflies, busy);
    this.stepButterflies(dt, m, body, look.butterflies, busy);

    this.debt += dt * m.flying * 30 * look.magic;
    while (this.debt > 1) {
      this.debt--;
      const at = this.v.set((Math.random() - 0.5) * 0.3, -0.38 + Math.random() * 0.6, (Math.random() - 0.5) * 0.25).applyMatrix4(body);
      this.emit(at, (Math.random() - 0.5) * 0.07, 0.03 + Math.random() * 0.06, 0, 0.8 + Math.random());
    }
    this.all.forEach((s, i) => {
      s.age += dt;
      s.v.multiplyScalar(Math.exp(-dt * 1.6));
      s.p.addScaledVector(s.v, dt);
      s.p.x -= m.vx * 1.1 * dt;
      const on = s.age < s.life;
      this.dust.set(i, s.p.x, s.p.y, s.p.z, on ? s.size : 0, on ? sin(Math.PI * Math.sqrt(s.age / s.life)) * look.magic : 0);
    });
    this.ideas += ((m.state === "thinking" && settled ? 1 : 0) - this.ideas) * chase(4, dt);
    const near = this.v.set(0.2, 0.2, 0.16).applyMatrix4(body);
    IDEAS.forEach(({ pace, phase, size }, i) => {
      const a = t * pace + phase;
      this.dust.set(DUST + i, near.x + 0.07 * cos(a), near.y + 0.05 * sin(a * 1.3), near.z, size, this.ideas * (0.75 + 0.25 * sin(t * 3)));
    });
    this.dust.upload();
  }

  dispose(): void {
    this.dust.dispose();
    for (const o of [this.wisps, this.motes, this.flies, ...this.wings]) {
      o.geometry.dispose();
      o.material.dispose();
    }
  }

  private emit(from: Vector3, x: number, y: number, z: number, life: number): void {
    const s = this.all.find((one) => one.age >= one.life);
    if (!s) return;
    s.age = 0;
    s.life = life;
    s.size = 5 + Math.random() * 9;
    s.p.copy(from);
    s.v.set(x, y, z);
  }

  private stepFlies(m: Motion, body: Matrix4, amount: number, busy: number): void {
    const { t } = m;
    const count = Math.ceil(amount * 3 - 0.01);
    this.flies.visible = count > 0;
    for (let i = 0; i < FIREFLIES; i++) {
      const own = (i * 0.618 + 0.2) % 1;
      const a = t * (0.21 + 0.12 * own) * (i % 2 ? -1 : 1) + i * 2.2 + 0.7 * sin(t * 0.37 + i);
      const r = 0.27 + 0.06 * sin(t * 0.43 + i * 1.3);
      const y = 0.03 + 0.31 * sin(t * (0.19 + 0.07 * own) + i * 2.6) + 0.025 * sin(t * 1.7 + i);
      const p = offFace(this.v.set(r * cos(a), y, r * sin(a))).applyMatrix4(body);
      const place = REST_PLACES[i];
      const cycle = (t + 9 + i * 8.5) % 24;
      const sat = place === undefined ? 0 : ease(13, 15.5, cycle) * (1 - ease(20.5, 22.5, cycle)) * (1 - m.flying);
      if (place !== undefined && sat > 0) p.lerp(this.place(place.bone, place.at), sat);
      const pulse = 0.5 + 0.5 * sin(t * (1.5 + own) + i * 2.1);
      const shown = i < count ? Math.min(1, amount * 3 - i) : 0;
      this.flyAt.set([p.x, p.y, p.z], i * 3);
      this.flyLook.set([shown * (1 - 0.8 * busy * front(p)), pulse * pulse, (1 - sat) * 0.5 * sin(t * 0.9 + i * 2) + sat * 0.25], i * 3);
    }
    this.flies.geometry.attributes.position!.needsUpdate = true;
    this.flies.geometry.attributes.k!.needsUpdate = true;
  }

  private stepButterflies(dt: number, m: Motion, body: Matrix4, amount: number, busy: number): void {
    const { t } = m;
    const count = Math.ceil(amount * 2 - 0.01);
    VISITS.forEach((visit, i) => {
      const mesh = this.wings[i]!;
      const c = (t + visit.every - visit.from) % visit.every;
      const here = ease(0, 2.2, c) * (1 - ease(visit.stay - 2.2, visit.stay, c)) * (1 - m.flying);
      mesh.visible = i < count && i < BUTTERFLIES && here > 0.01;
      if (!mesh.visible) return;
      const sat = visit.rest ? ease(6, 8, c) * (1 - ease(11.5, 13, c)) : 0;
      this.path(this.w, t + 0.06, visit.side, here, i).applyMatrix4(body);
      const p = this.path(this.v, t, visit.side, here, i).applyMatrix4(body);
      const vx = (this.w.x - p.x) * 16;
      const vy = (this.w.y - p.y) * 16;
      this.beats[i]! += dt * lerp(15 + 4 * sin(t * 1.3 + i), 2.2, sat);
      const beat = this.beats[i]!;
      p.y += 0.008 * sin(beat) * (1 - sat);
      if (sat > 0) p.lerp(this.place(BUTTERFLY_REST.bone, BUTTERFLY_REST.at), sat);
      mesh.position.copy(p);
      mesh.scale.setScalar(visit.size);
      mesh.rotation.set(-0.5 + 0.25 * sat - clamp(vy, -0.5, 0.5) * 0.6, clamp(vx * 3, -0.95, 0.95) * (1 - sat) + 0.55 * sat, -clamp(vx * 2.2, -0.7, 0.7) * (1 - sat) - 0.2 * sat, "YXZ");
      mesh.material.uniforms.flap!.value = lerp(0.35 + 0.85 * sin(beat), 0.75 + 0.5 * sin(beat), sat);
      mesh.material.uniforms.a!.value = here * Math.min(1, amount * 2 - i) * (1 - 0.85 * busy * front(p));
    });
  }

  private path(to: Vector3, t: number, side: number, here: number, i: number): Vector3 {
    const a = t * 0.42 * side + i * 2.4 + 0.5 * sin(t * 0.7 + i);
    const r = 0.3 + 0.04 * sin(t * 0.9 + i) + 0.22 * (1 - here);
    return offFace(to.set(r * cos(a), 0.08 + 0.2 * sin(t * 0.5 + i * 1.9) + 0.035 * sin(t * 2.1 + i) + 0.12 * (1 - here), r * 0.9 * sin(a)));
  }

  private place(bone: string, at: readonly [number, number, number]): Vector3 {
    return this.w.set(...at).applyMatrix4(this.bones[bone]!.matrixWorld);
  }
}

const offFace = (p: Vector3): Vector3 => {
  const before = ease(-0.02, 0.16, p.z) * (1 - ease(0.15, 0.29, Math.abs(p.x + 0.02)));
  p.y = lerp(p.y, Math.min(p.y, -0.17), before);
  return p;
};
const front = (p: Vector3): number => ease(0, 0.1, p.z) * (1 - ease(0.16, 0.26, Math.abs(p.x))) * (1 - ease(0.05, 0.12, p.y));

function ribbons(): BufferGeometry {
  const k: number[] = [];
  const index: number[] = [];
  for (let id = 0; id < WISPS; id++) {
    for (let i = 0; i <= WISP_STEPS; i++) {
      for (let lane = 0; lane <= WISP_LANES; lane++) {
        const at = k.length / 3;
        const next = at + WISP_LANES + 1;
        k.push(i / WISP_STEPS, (lane / WISP_LANES) * 2 - 1, id);
        if (i < WISP_STEPS && lane < WISP_LANES) index.push(at, at + 1, next, next, at + 1, next + 1);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("k", new BufferAttribute(new Float32Array(k), 3));
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(k.length), 3));
  geometry.setIndex(index);
  return geometry;
}

function seeds(): BufferGeometry {
  const k = new Float32Array(MOTES * 4);
  for (let i = 0; i < MOTES; i++) k.set([(i * 0.618) % 1, (i * 0.7549) % 1, i % WISPS, (i * 0.5698) % 1], i * 4);
  const geometry = new BufferGeometry();
  geometry.setAttribute("k", new BufferAttribute(k, 4));
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(MOTES * 3), 3));
  return geometry;
}
