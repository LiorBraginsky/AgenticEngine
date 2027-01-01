import {
  Bone, BufferAttribute, BufferGeometry, Color, Euler, Group, InterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, NoColorSpace, PerspectiveCamera,
  PlaneGeometry, Scene, ShaderMaterial, Skeleton, SkinnedMesh, Texture, Vector3,
} from "three";
import type { Model } from "./data.js";
import { Air } from "./air.js";
import { BODY_FRAGMENT, BODY_VERTEX, EYE_FRAGMENT, EYE_VERTEX } from "./glsl.js";
import { GLOW, Heart, Magic, paint } from "./light.js";
import type { Motion } from "./motion.js";
import { Ears } from "./ears.js";
import { clamp, lerp } from "./num.js";
import { Springs } from "./springs.js";
import type { Tuning } from "./types.js";

const DISTANCE = 3.25;
const BODY_SHARE = 0.625;
const DOT_SCALE = 0.00275;
const HEART = { low: -0.17, high: 0.04 };
const FACE = { yaw: 0.2, roll: 0.05 };
const EYES = { apart: 0.0453, width: 0.0127, height: 0.0256, right: 0.0065, up: 0.0016, front: 0.014 };

export interface Body {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  step(dt: number, motion: Motion, look: Tuning): void;
  flash(): void;
  paint(look: Tuning): void;
  restart(): void;
  fit(width: number, height: number, dpr: number, size: number): void;
  dispose(): void;
}

export function createBody(model: Model): Body {
  const scene = new Scene();
  const camera = new PerspectiveCamera(22, 1, 0.1, 20);
  camera.position.set(0, 0.05, DISTANCE);
  camera.lookAt(0, 0, 0);
  const tilt = new Group();
  const group = new Group();
  tilt.add(group);
  scene.add(tilt);

  const skin = new Texture(model.skin);
  skin.colorSpace = NoColorSpace;
  skin.flipY = false;
  skin.anisotropy = 8;
  skin.needsUpdate = true;

  const u = {
    map: { value: skin }, glowC: { value: new Color() }, tint: { value: new Color() }, glow: { value: 0 }, level: { value: 0 },
    sat: { value: 1 }, trans: { value: 0.5 }, time: { value: 0 }, face: { value: 1 }, dent: { value: 0 }, ears: { value: [] as readonly Vector3[] }, mag: { value: 0 }, pulse: { value: 1 }, heartY: { value: 0 }, magC: { value: new Color() },
  };
  const geometry = meshOf(model);
  const { bones, root } = skeletonOf(model);
  group.add(root);
  const depth = new ShaderMaterial({ uniforms: u, vertexShader: BODY_VERTEX, fragmentShader: "void main(){gl_FragColor=vec4(0.);}", colorWrite: false });
  const leaves = new ShaderMaterial({ uniforms: u, vertexShader: BODY_VERTEX, fragmentShader: BODY_FRAGMENT, transparent: true, premultipliedAlpha: true, depthWrite: false });
  group.updateMatrixWorld(true);
  const skeleton = new Skeleton(model.bones.map(([name]) => bones[name]!));
  [depth, leaves].forEach((material, i) => {
    const mesh = new SkinnedMesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = i;
    group.add(mesh);
    mesh.bind(skeleton, new Matrix4());
  });

  const head = bones.head!;
  const face = new Group();
  face.quaternion.setFromEuler(new Euler(0, FACE.yaw, FACE.roll, "YXZ")).invert();
  head.add(face);
  const eyes = eyesOf(model, face).map((at) => {
    const uniforms = {
      col: { value: new Color() }, halo: u.glowC, open: { value: 1 }, smile: { value: 0 }, power: { value: 1 }, wide: { value: 1 },
    };
    const mesh = new Mesh(new PlaneGeometry(6, 6), new ShaderMaterial({ uniforms, vertexShader: EYE_VERTEX, fragmentShader: EYE_FRAGMENT, ...GLOW }));
    mesh.renderOrder = 3;
    face.add(mesh);
    return { mesh, uniforms, at };
  });
  const ears = new Ears(bones, model);
  u.ears.value = ears.places;
  const springs = new Springs(bones);
  const air = new Air(bones, scene, group, u.glowC.value);
  const heart = new Heart(bones.chest!, model.bones.find(([name]) => name === "chest")![2][1], u.glowC.value);
  const magic = new Magic(scene);

  return {
    scene,
    camera,
    flash() {
      magic.flash = 1;
      air.burst(magic.center);
    },
    paint(look) {
      paint(u.glowC.value, look.glowColor);
      paint(u.tint.value, look.tint);
      u.sat.value = look.saturation;
      u.trans.value = look.translucency;
      u.heartY.value = lerp(HEART.low, HEART.high, look.heartHeight);
      heart.place(u.heartY.value);
      for (const e of eyes) paint(e.uniforms.col.value, look.eyeColor);
    },
    step(dt, m, look) {
      const { pose: p, t } = m;
      const breath = Math.sin(t * 1.6);
      tilt.rotation.z = p.br;
      group.position.y = p.up;
      group.rotation.set(p.bp, p.by, 0, "YXZ");
      bones.chest!.rotation.set(p.bp * 0.35 + 0.02 * breath, p.by * 0.12, 0);
      bones.chest!.scale.set(1 + 0.014 * breath, 1 + 0.006 * breath, 1 + 0.022 * breath);
      head.rotation.set(p.hp, p.hy + FACE.yaw, p.hr + FACE.roll, "YXZ");
      head.scale.setScalar(look.headSize);
      bones.armL!.rotation.set(0, p.Lf, -p.La, "ZYX");
      bones.armR!.rotation.set(0, -p.Rf, p.Ra, "ZYX");
      bones.handL!.rotation.set(0, p.lf, -p.la, "ZYX");
      bones.handR!.rotation.set(0, -p.rf, p.ra, "ZYX");
      scene.updateMatrixWorld(true);
      ears.step(m.covering, t);
      u.dent.value = ears.press;
      springs.step(dt, t, m.vx, m.vy, look.capeSoftness);
      group.updateMatrixWorld(true);

      const gx = clamp(m.gaze.x + p.hy * 0.35, -1, 1);
      const gy = clamp(m.gaze.y + p.hp * 0.5, -1, 1);
      for (const e of eyes) {
        e.mesh.position.set(e.at.x + gx * 0.016, e.at.y - gy * 0.012, e.at.z + gx * 0.004);
        e.mesh.scale.set(EYES.width * look.eyeSize, EYES.height * look.eyeSize, 1);
        e.uniforms.open.value = clamp(p.eo * m.lid, 0.07, 1.15);
        e.uniforms.smile.value = clamp(p.es * m.lid);
        e.uniforms.wide.value = p.ew;
        e.uniforms.power.value = (0.7 + 0.5 * p.g + m.voice) * look.glow;
      }
      u.glow.value = p.g * look.glow * (1 + 0.12 * Math.sin(t * 2.3));
      u.level.value = m.state === "speaking" || m.state === "listening" ? m.voice * look.glow : 0;
      u.pulse.value = 0.86 + 0.2 * Math.sin(t * 1.7) + 0.08 * Math.sin(t * 4.3 + 1);
      heart.step((0.3 + u.glow.value * 0.55 + u.level.value * 0.45) * u.pulse.value * (1 - 0.7 * magic.amount));
      u.face.value = clamp(p.eo + 0.2, 0.2, 1);
      u.time.value = t;
      magic.step(dt, m, bones.handL!.matrixWorld, bones.handR!.matrixWorld, look);
      air.step(dt, m, group.matrixWorld, look, magic.amount);
      u.mag.value = magic.amount * (0.75 + 0.5 * magic.flash) * Math.min(1.3, look.glow);
      u.magC.value.copy(magic.color);
    },
    restart() {
      springs.restart();
      magic.restart();
    },
    fit(width, height, dpr, size) {
      const perUnit = Math.min(width, height) * BODY_SHARE * size;
      camera.aspect = width / height;
      camera.fov = (Math.atan(height / perUnit / 2 / DISTANCE) * 360) / Math.PI;
      camera.updateProjectionMatrix();
      const px = perUnit * DOT_SCALE;
      air.setPx(px);
      magic.setPx(Math.max(px, dpr * 0.62));
    },
    dispose() {
      geometry.dispose();
      skin.dispose();
      skeleton.dispose();
      depth.dispose();
      leaves.dispose();
      for (const e of eyes) {
        e.mesh.geometry.dispose();
        e.mesh.material.dispose();
      }
      heart.dispose();
      air.dispose();
      magic.dispose();
    },
  };
}

function eyesOf(model: Model, face: Group): Vector3[] {
  const headAt = new Vector3(...model.bones.find(([name]) => name === "head")![2]);
  const back = face.quaternion.clone().invert();
  const [a, b] = model.eyes.map(([x, y, z]) => new Vector3(x, y, z).sub(headAt).applyQuaternion(back)) as [Vector3, Vector3];
  const slope = (b.z - a.z) / (b.x - a.x);
  const middle = a.clone().add(b).multiplyScalar(0.5);
  return [-EYES.apart, EYES.apart].map((side) => {
    const x = EYES.right + side;
    return new Vector3(middle.x + x, middle.y + EYES.up, middle.z + x * slope + EYES.front);
  });
}

function meshOf({ mesh, layout }: Model): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(mesh, ...layout.position), 3));
  const normal = new InterleavedBuffer(new Int8Array(mesh, ...layout.normal), 4);
  geometry.setAttribute("normal", new InterleavedBufferAttribute(normal, 3, 0, true));
  geometry.setAttribute("inner", new InterleavedBufferAttribute(normal, 1, 3, true));
  geometry.setAttribute("uv", new BufferAttribute(new Uint16Array(mesh, ...layout.uv), 2, true));
  geometry.setAttribute("skinIndex", new BufferAttribute(new Uint8Array(mesh, ...layout.skinIndex), 4));
  geometry.setAttribute("skinWeight", new BufferAttribute(new Uint8Array(mesh, ...layout.skinWeight), 4, true));
  geometry.setIndex(new BufferAttribute(new Uint32Array(mesh, ...layout.index), 1));
  return geometry;
}

function skeletonOf(model: Model): { bones: Record<string, Bone>; root: Bone } {
  const list = model.bones.map(([name, parent, [x, y, z]]) => {
    const bone = new Bone();
    bone.name = name;
    const from = model.bones[parent]?.[2] ?? [0, 0, 0];
    bone.position.set(x - from[0], y - from[1], z - from[2]);
    return bone;
  });
  model.bones.forEach(([, parent], i) => list[parent]?.add(list[i]!));
  return { bones: Object.fromEntries(list.map((b) => [b.name, b])), root: list[0]! };
}
