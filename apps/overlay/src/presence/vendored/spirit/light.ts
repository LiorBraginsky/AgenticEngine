import {
  type Blending, type Bone, BufferAttribute, BufferGeometry, Color, CustomBlending, Euler, type Matrix4, Mesh, OneFactor,
  OneMinusSrcAlphaFactor, PlaneGeometry, Points, Quaternion, type Scene, ShaderMaterial, Vector3,
} from "three";
import { FIGURES } from "./figures.js";
import { DOT_VERTEX, DUSK_FRAGMENT, DUSK_VERTEX, FIGURE_FRAGMENT, HEART_FRAGMENT, HEART_VERTEX } from "./glsl.js";
import type { Motion } from "./motion.js";
import { chase, clamp, lerp, TAU } from "./num.js";
import type { Tuning } from "./types.js";

const { sin, cos } = Math;
export const GLOW = {
  transparent: true, depthWrite: false, premultipliedAlpha: true, blending: CustomBlending as Blending,
  blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
} as const;

export const paint = (to: Color, hex: string): Color => to.set(hex).convertLinearToSRGB();

export class Dots {
  readonly at: Float32Array;
  readonly look: Float32Array;
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  constructor(count: number, vertexShader: string, fragmentShader: string, color: Color, order: number, depthTest: boolean) {
    this.at = new Float32Array(count * 3);
    this.look = new Float32Array(count * 2);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(this.at, 3));
    geometry.setAttribute("k", new BufferAttribute(this.look, 2));
    const uniforms = { px: { value: 1 }, time: { value: 0 }, col: { value: color } };
    this.points = new Points(geometry, new ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...GLOW, depthTest }));
    this.points.frustumCulled = false;
    this.points.renderOrder = order;
  }
  set(i: number, x: number, y: number, z: number, size: number, alpha: number): void {
    this.at[i * 3] = x;
    this.at[i * 3 + 1] = y;
    this.at[i * 3 + 2] = z;
    this.look[i * 2] = size;
    this.look[i * 2 + 1] = alpha;
  }
  upload(): void {
    this.points.geometry.attributes.position!.needsUpdate = true;
    this.points.geometry.attributes.k!.needsUpdate = true;
  }
  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

export class Heart {
  private readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  constructor(chest: Bone, private readonly chestY: number, color: Color) {
    const uniforms = { col: { value: color }, a: { value: 0 } };
    this.mesh = new Mesh(new PlaneGeometry(0.5, 0.5), new ShaderMaterial({ uniforms, vertexShader: HEART_VERTEX, fragmentShader: HEART_FRAGMENT, ...GLOW, depthTest: false }));
    this.mesh.renderOrder = 2;
    chest.add(this.mesh);
  }
  place(y: number): void {
    this.mesh.position.set(-0.007, y - this.chestY, 0);
  }
  step(power: number): void {
    this.mesh.material.uniforms.a!.value = power;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const FIGURE_POINTS = 420;
const STREAM_POINTS = 56;

export class Magic {
  amount = 0;
  flash = 0;
  readonly center = new Vector3();
  readonly color = new Color();
  private readonly dots: Dots;
  private readonly dusk: Mesh<PlaneGeometry, ShaderMaterial>;
  private readonly offset = new Float32Array(FIGURE_POINTS * 3);
  private readonly speed = new Float32Array(FIGURE_POINTS * 3);
  private spin = 0;
  private placed = false;
  private readonly left = new Vector3();
  private readonly right = new Vector3();
  private readonly v = new Vector3();
  private readonly goal = new Color();
  private readonly own = new Color();
  private readonly euler = new Euler();
  private readonly turn = new Quaternion();

  constructor(scene: Scene) {
    this.dots = new Dots(FIGURE_POINTS + STREAM_POINTS, DOT_VERTEX, FIGURE_FRAGMENT, this.color, 6, false);
    const uniforms = { col: { value: this.color }, a: { value: 0 }, f: { value: 0 } };
    this.dusk = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({ uniforms, vertexShader: DUSK_VERTEX, fragmentShader: DUSK_FRAGMENT, ...GLOW, depthTest: false }));
    this.dusk.renderOrder = 5;
    this.dots.points.visible = this.dusk.visible = false;
    scene.add(this.dots.points, this.dusk);
  }
  setPx(px: number): void {
    this.dots.points.material.uniforms.px!.value = px;
  }

  restart(): void {
    this.placed = false;
  }

  step(dt: number, m: Motion, handL: Matrix4, handR: Matrix4, look: Tuning): void {
    const on = m.state === "working" && m.flying < 0.2;
    this.amount += ((on ? 1 : 0) - this.amount) * chase(on ? 5 : 7, dt);
    const visible = this.amount > 0.012;
    this.dots.points.visible = this.dusk.visible = visible;
    if (!visible) {
      this.placed = false;
      return;
    }

    const { left, right, v, center, offset, speed } = this;
    const { t, press } = m;
    left.set(-0.045, -0.02, 0.015).applyMatrix4(handL);
    right.set(0.05, -0.02, 0).applyMatrix4(handR);
    v.copy(left).add(right).multiplyScalar(0.5);
    v.z += 0.07;
    v.y += 0.03;
    const fresh = !this.placed;
    if (fresh) center.copy(v);
    this.placed = true;
    center.lerp(v, chase(14, dt));

    const figure = FIGURES[m.figure];
    const open = 1 - press;
    const radius = 0.15 * look.magicSize * (0.1 + 0.9 * open) * (1 + 0.05 * sin(t * 3));
    const lean = Math.atan2(right.y - left.y, right.x - left.x);
    this.flash *= Math.exp(-dt * 4.5);
    this.spin += dt * (0.9 * figure.spin + 9 * press);
    this.euler.set(
      figure.flat ? 0.95 : 0.22 + (figure.tilt ?? 0) + 0.12 * sin(t * 0.9),
      figure.spin ? this.spin : 0.35 * sin(t * 1.1),
      lean * 0.9,
      "ZXY",
    );
    this.turn.setFromEuler(this.euler);
    this.goal.set(look.glowColor).lerp(this.own.set(figure.color), look.magicColor).convertLinearToSRGB();
    this.color.lerp(this.goal, chase(6, dt));

    const scale = Math.sqrt(look.magicSize);
    for (let i = 0; i < FIGURE_POINTS; i++) {
      const u = i / FIGURE_POINTS;
      const own = sin(i * 91.7) * 0.5 + 0.5;
      const w = 15 * (0.7 + 0.6 * own);
      v.set(...figure.at(u, i, FIGURE_POINTS, t)).applyQuaternion(this.turn).multiplyScalar(radius * (1 + press * (own - 0.3) * 1.4));
      for (let a = 0; a < 3; a++) {
        const j = i * 3 + a;
        const goal = a === 0 ? v.x : a === 1 ? v.y : v.z;
        if (fresh) offset[j] = goal;
        speed[j]! += ((goal - offset[j]!) * w * w - 1.5 * w * speed[j]!) * dt;
        offset[j]! += speed[j]! * dt;
      }
      const run = (0.5 + 0.5 * sin(u * TAU * 3 - t * 3.2)) ** 6;
      const twinkle = i % 19 === 0 ? 3 + 3 * sin(t * 5 + i * 2.4) : 0;
      this.dots.set(
        i, center.x + offset[i * 3]!, center.y + offset[i * 3 + 1]!, center.z + offset[i * 3 + 2]!,
        (4.6 + 4.6 * run + twinkle + 3 * this.flash) * scale, this.amount * Math.min(1, 0.72 + 0.35 * run + 0.3 * this.flash),
      );
    }
    for (let i = 0; i < STREAM_POINTS; i++) {
      const hand = i % 2 ? left : right;
      const u = (i / STREAM_POINTS + t * 0.55) % 1;
      const a = u * 7 + t * 4 + (i % 2) * 3;
      const arc = sin(Math.PI * u);
      this.dots.set(
        FIGURE_POINTS + i,
        lerp(hand.x, center.x, u) + cos(a) * 0.022 * arc,
        lerp(hand.y, center.y, u) + sin(a) * 0.022 * arc + 0.03 * arc,
        lerp(hand.z, center.z, u) + 0.01,
        3.6 + 3 * (1 - u), this.amount * arc * 0.75,
      );
    }
    this.dots.upload();
    this.dusk.position.copy(center);
    this.dusk.scale.setScalar(0.5 * look.magicSize * (0.55 + 0.45 * open + 0.25 * this.flash));
    this.dusk.material.uniforms.a!.value = this.amount;
    this.dusk.material.uniforms.f!.value = clamp(press * 0.75 + this.flash);
  }
  dispose(): void {
    this.dots.dispose();
    this.dusk.geometry.dispose();
    this.dusk.material.dispose();
  }
}
