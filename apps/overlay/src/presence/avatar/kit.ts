/** Small helpers for drawing on the whole canvas. */
import { BufferAttribute, BufferGeometry, CustomBlending, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial } from "three";
import { AURA_FRAG, QUAD_VERT } from "./glsl.js";

export type Uniforms = Record<string, { value: unknown }>;

/** Premultiplied "over", so the canvas composites correctly on any background. */
export const OVER = {
  transparent: true,
  blending: CustomBlending,
  blendSrc: OneFactor,
  blendDst: OneMinusSrcAlphaFactor,
  blendSrcAlpha: OneFactor,
  blendDstAlpha: OneMinusSrcAlphaFactor,
} as const;

/** One triangle that covers the canvas. */
export function coverGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

export function coverMesh(geometry: BufferGeometry, fragmentShader: string, uniforms: Uniforms, order: number): Mesh {
  const mesh = new Mesh(geometry, new ShaderMaterial({
    vertexShader: QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...OVER,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  return mesh;
}

/** The glow behind a body and the light passing in front of it. */
export function auraMeshes(geometry: BufferGeometry, uniforms: Uniforms): [back: Mesh, front: Mesh] {
  return [
    coverMesh(geometry, AURA_FRAG, { ...uniforms, uFront: { value: 0 } }, 0),
    coverMesh(geometry, AURA_FRAG, { ...uniforms, uFront: { value: 1 } }, 10),
  ];
}
