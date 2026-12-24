import { Vector2, Vector3, WebGLRenderer } from "three";
import { background } from "../../lifecycle/background.js";
import { HISTORY, type Frame } from "./motion.js";
import { orbScene, RADIUS } from "./orb.js";

const WARM_PX = 32;

export interface Stage {
  readonly ready: boolean;
  draw(to: CanvasRenderingContext2D, frame: Frame, light: number, cssPx: number): void;
  release(): void;
}

let shared: { stage: Omit<Stage, "release">; users: Set<() => void> } | undefined;

export function joinStage(onLost: () => void): Stage | null {
  shared ??= createStage();
  if (shared === undefined) return null;
  const mine = shared;
  mine.users.add(onLost);
  return {
    get ready() {
      return mine.stage.ready;
    },
    draw: mine.stage.draw,
    release() {
      mine.users.delete(onLost);
    },
  };
}

function createStage(): typeof shared {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power" });
  } catch {
    return undefined;
  }
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  const surface = renderer.domElement;
  const users = new Set<() => void>();
  let side = 0;

  const u = {
    uTime: { value: 0 }, uSpin: { value: 0 }, uFlow: { value: 0 }, uTwist: { value: 0 }, uOrbitPhase: { value: 0 },
    uEnergy: { value: 0 }, uWobble: { value: 0 }, uFreq: { value: 1 }, uSharp: { value: 0 }, uSwirl: { value: 0 },
    uShape: { value: 0 }, uShapePhase: { value: 0 }, uSpark: { value: 0 },
    uRelief: { value: 0 }, uWave: { value: 0 }, uWaveFreq: { value: 1 }, uBumps: { value: 1 }, uBumpHeight: { value: 1 }, uBlots: { value: new Vector2() }, uDir: { value: 0 }, uFocus: { value: 0 }, uBright: { value: 1 },
    uLevel: { value: 0 }, uPull: { value: 0 }, uPullPhase: { value: 0 },
    uHistory: { value: new Float32Array(HISTORY) },
    uRadius: { value: 0.6 }, uPx: { value: 0.01 }, uDetail: { value: 1 }, uLight: { value: 0 }, uTilt: { value: 0 },
    uOffset: { value: new Vector2() }, uStretch: { value: new Vector2(1, 1) },
    uA: { value: new Vector3() }, uB: { value: new Vector3() }, uC: { value: new Vector3() },
  };
  const orb = orbScene(u);

  let ready = false;
  let gone = false;
  const warm = (layer: number): void => {
    if (gone) return;
    if (layer === orb.scene.children.length) {
      ready = true;
      return;
    }
    if (side === 0) grow(WARM_PX);
    orb.fit(WARM_PX);
    orb.scene.children.forEach((mesh, i) => { mesh.visible = i === layer; });
    renderer.setViewport(0, 0, WARM_PX, WARM_PX);
    renderer.setScissor(0, 0, WARM_PX, WARM_PX);
    renderer.setScissorTest(true);
    renderer.render(orb.scene, orb.camera);
    renderer.getContext().flush();
    setTimeout(() => warm(layer + 1), 0);
  };
  const grow = (px: number): void => {
    side = px;
    renderer.setSize(side, side, false);
  };

  const onContextLost = (): void => {
    gone = true;
    orb.dispose();
    renderer.dispose();
    if (shared?.stage === stage) shared = undefined;
    for (const lost of [...users]) lost();
  };
  surface.addEventListener("webglcontextlost", onContextLost, { once: true });

  const stage = {
    get ready() {
      return ready;
    },
    draw(to: CanvasRenderingContext2D, f: Frame, light: number, cssPx: number): void {
      const px = Math.min(to.canvas.width, to.canvas.height);
      if (px > side) grow(px);
      const t = Math.min(1, Math.max(0, (cssPx - 24) / 52));
      const detail = t * t * (3 - 2 * t);
      const radius = RADIUS.small + (RADIUS.large - RADIUS.small) * detail;
      u.uRadius.value = radius * f.scale;
      u.uDetail.value = detail;
      u.uPx.value = 2 / px;
      u.uLight.value = light;
      u.uOffset.value.set(f.x * radius, f.y * radius);
      u.uStretch.value.set(1 - f.stretch * 0.6, 1 + f.stretch);
      u.uTilt.value = f.tilt;
      u.uA.value.fromArray(f.a);
      u.uB.value.fromArray(f.b);
      u.uC.value.fromArray(f.c);
      u.uHistory.value.set(f.history);
      u.uTime.value = f.time;
      u.uSpin.value = f.spin;
      u.uFlow.value = f.flow;
      u.uTwist.value = f.twist;
      u.uOrbitPhase.value = f.orbitPhase;
      u.uEnergy.value = f.energy;
      u.uWobble.value = f.wobble;
      u.uFreq.value = f.freq;
      u.uSharp.value = f.sharp;
      u.uSwirl.value = f.swirl;
      u.uShape.value = f.shape;
      u.uShapePhase.value = f.shapePhase;
      u.uSpark.value = f.spark;
      u.uRelief.value = f.relief;
      u.uWave.value = f.wave;
      u.uWaveFreq.value = f.waveFreq;
      u.uBumps.value = f.bumps;
      u.uBumpHeight.value = f.bumpHeight;
      u.uBlots.value.set(f.dotBlots, f.dashBlots);
      u.uDir.value = f.dir;
      u.uFocus.value = f.focus;
      u.uBright.value = f.brightness;
      u.uLevel.value = f.level;
      u.uPull.value = f.pull;
      u.uPullPhase.value = f.pullPhase;
      orb.prepare(f, px);

      renderer.setViewport(0, 0, px, px);
      renderer.setScissor(0, 0, px, px);
      renderer.setScissorTest(true);
      renderer.clear();
      renderer.render(orb.scene, orb.camera);
      const { width, height } = to.canvas;
      to.clearRect(0, 0, width, height);
      to.drawImage(surface, 0, side - px, px, px, (width - px) / 2, (height - px) / 2, px, px);
    },
  };
  orb.fit(WARM_PX);
  background(renderer.compileAsync(orb.scene, orb.camera).then(() => warm(0), (failure: unknown) => {
    ready = true;
    throw failure;
  }), "presence/orb-graphics");
  return { stage, users };
}
