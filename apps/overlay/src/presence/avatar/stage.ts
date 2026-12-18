/**
 * One WebGL context for every avatar on the page.
 *
 * Browsers cap live contexts (WebKit at 16) and each one compiles its own shaders, so avatars
 * share a renderer: it draws a frame off screen and the avatar's own 2D canvas copies it.
 * The stage appears with the first avatar and frees its context with the last.
 */
import { Vector2, Vector3, WebGLRenderer } from "three";
import { HISTORY, type Frame } from "./motion.js";
import { orbScene, RADIUS } from "./orb.js";

export interface Stage {
  draw(to: CanvasRenderingContext2D, frame: Frame, light: number, cssPx: number): void;
  release(): void;
}

let shared: { stage: Stage; users: Set<() => void> } | undefined;

/** Joins the shared stage, or returns null when WebGL is unavailable. */
export function joinStage(onLost: () => void): Stage | null {
  shared ??= createStage();
  if (shared === undefined) return null;
  const mine = shared;
  mine.users.add(onLost);
  return {
    draw: mine.stage.draw,
    release() {
      if (mine.users.delete(onLost) && mine.users.size === 0) mine.stage.release();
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

  const free = (): void => {
    surface.removeEventListener("webglcontextlost", onContextLost);
    orb.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    if (shared?.stage === stage) shared = undefined;
  };
  // A lost context is not restored: everyone shows their fallback and may mount again.
  const onContextLost = (): void => {
    if (shared?.stage === stage) shared = undefined;
    for (const lost of [...users]) lost();
  };
  surface.addEventListener("webglcontextlost", onContextLost);

  const stage: Stage = {
    draw(to, f, light, cssPx) {
      const px = Math.min(to.canvas.width, to.canvas.height);
      if (px > side) {
        side = px; // only ever grows: resizing reallocates the drawing buffer
        renderer.setSize(side, side, false);
      }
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
      // GL's origin is bottom left, so the picture sits in the lower left corner of the surface.
      to.drawImage(surface, 0, side - px, px, px, (width - px) / 2, (height - px) / 2, px, px);
    },
    release: free,
  };
  return { stage, users };
}
