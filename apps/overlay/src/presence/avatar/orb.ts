/** The orb, back to front: glow, glass ball, lines, dots and dashes, and the curious light passing by. */
import { Camera, Scene, type ShaderMaterial } from "three";
import { blotsLayer } from "./blots.js";
import { COMMON } from "./glsl.js";
import { auraMeshes, coverGeometry, coverMesh, type Uniforms } from "./kit.js";
import { linesLayer } from "./lines.js";
import type { Frame } from "./motion.js";

/** A dark glass ball under the lines, so they read as lying on something solid. */
const BALL = /* glsl */ `
${COMMON}
uniform float uRelief;
varying vec2 vUv;
void main(){
  vec2 p = rot(uTilt)*(vUv - uOffset)/uStretch/uRadius/0.95;
  float r = length(p)/(1.0 + surface(vec3(normalize(p + 1e-5), 0.0)*0.8)*0.9);
  float edge = 1.0 - smoothstep(1.0 - 2.5*uPx/uRadius, 1.0, r);
  if (edge <= 0.0) discard;
  float z = sqrt(max(1.0 - r*r, 0.0));
  float lit = 0.5 + 0.5*dot(vec3(p, z), normalize(vec3(-0.45, 0.75, 0.5)));
  float v = wave(min(r, 1.0));
  vec3 col = mix(uA, uB, 0.5 - 0.5*p.y)*(0.25 + 0.75*lit);
  float rim = pow(1.0 - z, 3.0);
  float core = exp(-r*r*4.0);
  float a = mix(0.80, mix(0.16, 0.22, uLight), uDetail) + 0.20*lit*lit + rim*0.45 + core*(0.10*uEnergy + 0.40*uLevel) + 0.25*v;
  col = mix(col, uC, clamp(rim*0.5 + core*(0.25 + 0.4*uLevel), 0.0, 1.0));
  float unfolded = pow(1.0 - uShape, 4.0); // working forms are not balls: wait until the body is round again
  gl_FragColor = emit(col*(1.0 + 0.5*v), a*edge*unfolded*(1.0 - uRelief));
  // A heaving surface has no fixed outline: only a soft light stays inside.
  float inside = (smoothstep(1.0, 0.2, r)*0.20 + core*(0.10 + 0.45*uLevel))*uRelief*unfolded;
  gl_FragColor += emit(mix(col, uC, core*0.35), inside)*(1.0 - gl_FragColor.a);
}`;

/** Body radius at icon sizes and at full detail, 1 = half the canvas. */
export const RADIUS = { small: 0.78, large: 0.64 } as const;

export interface OrbScene {
  readonly scene: Scene;
  readonly camera: Camera;
  /** Call before each draw. `px` is the canvas size in device pixels. */
  prepare(frame: Frame, px: number): void;
  dispose(): void;
}

export function orbScene(uniforms: Uniforms): OrbScene {
  const scene = new Scene();
  const cover = coverGeometry();
  const [back, front] = auraMeshes(cover, uniforms);
  const ball = coverMesh(cover, BALL, uniforms, 5);
  const lines = linesLayer(uniforms);
  const blots = blotsLayer(uniforms);
  scene.add(back, ball, lines.mesh, blots.mesh, front);
  return {
    scene, camera: new Camera(),
    prepare(f, px) {
      lines.fit(px);
      // What would not show is not drawn: idle has no blots, and only curiosity has the light.
      blots.mesh.visible = f.dotBlots > 0.02 || f.dashBlots > 0.02;
      if (blots.mesh.visible) blots.fit(px);
      front.visible = f.spark > 0.01;
      ball.visible = f.shape < 0.9;
    },
    dispose() {
      cover.dispose();
      lines.dispose();
      blots.dispose();
      for (const m of [back, ball, front]) (m.material as ShaderMaterial).dispose();
    },
  };
}
