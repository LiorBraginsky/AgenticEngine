/** Where a piece of the surface is right now. Lines, dots and dashes all ask here, so they sit on one body. */
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial } from "three";
import { COMMON } from "./glsl.js";
import { OVER, type Uniforms } from "./kit.js";

/** GLSL `place()`: currents, voice waves, the spiral while thinking and the forms built while working. */
export const BODY = /* glsl */ `
${COMMON}
uniform float uMote;

struct Piece { vec3 p; vec3 col; float alpha; float crest; float voice; float open; };
uniform float uRelief, uBumps, uBumpHeight;
uniform vec2 uBlots; // how much of the surface dots and dashes may take, 0..1 each

// How the globe turns and leans.
vec3 turn(vec3 v){
  v.xz *= rot(uSpin*2.0);
  v.yz *= rot(0.38);
  v.xy *= rot(-0.20);
  return v;
}
// What covers the surface here. 0 lines, towards 1 dots, towards -1 dashes. The blots wander slowly.
float blot(vec3 rest){
  float n = noise(rest*1.45 + vec3(uFlow*0.13, -uFlow*0.10, 4.0));
  float shore = 0.06 + 0.8*(1.0 - (n > 0.0 ? uBlots.x : uBlots.y)); // rises until the last blot is under water
  return sign(n)*smoothstep(shore, shore + 0.11, abs(n));
}

// Working forms, each a way to fold the unit sphere: 0 torus, 1 cube, 2 hourglass, 3 diamond.
// w says whether its poles are open, so lines do not crowd there.
vec4 form(vec3 d, float which){
  float lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 out_ = d.xz/max(length(d.xz), 1e-4);
  if (which < 0.5) return vec4(vec3(out_.x, 0.0, out_.y)*(0.74 + 0.38*cos(lat*2.0)) + vec3(0.0, 0.38*sin(lat*2.0), 0.0), 1.0);
  vec3 s = abs(d);
  if (which < 1.5) { s *= s*s; return vec4(d/pow(dot(s, s), 1.0/6.0)*0.80, 0.0); }
  float h = lat/1.5708;
  if (which < 2.5) return vec4(vec3(out_.x, 0.0, out_.y)*(0.16 + 0.72*h*h) + vec3(0.0, h*0.98, 0.0), 1.0);
  return vec4(d/pow(dot(pow(s, vec3(1.15)), vec3(1.0)), 1.0/1.15)*1.22, 0.0);
}

// rest: where it rests on the unit sphere.
Piece place(vec3 rest){
  // For a voice (uRelief) the currents lift the surface into waves and carry it further.
  float raise = mix(0.015, 0.14*uBumpHeight, uRelief);
  float drift = mix(0.03, 0.13, uRelief);
  float quiet = mix(0.5, 0.3, uRelief); // how visible it stays between the currents
  float bumps = mix(1.0, uBumps, uRelief);
  float sway = mix(1.0, uBumpHeight, uRelief); // how far the body and the voice bend it out of round
  vec3 d = turn(rest);
  d.xz *= rot(uSwirl*0.3*d.y*(1.5 + 0.5*sin(uTwist*1.6)));
  d = normalize(d + drift*vec3(noise(d*1.7 + uFlow*0.6), noise(d*1.7 + 9.0 - uFlow*0.5), noise(d*1.7 + 21.0)));

  // Currents run over the sphere as bright, raised ridges with dark water between them.
  float n = noise(d*1.6*bumps + vec3(0.0, uFlow*0.5, 0.0));
  float current = sin((d.y*1.3 + n*2.6)*3.4*bumps + uFlow*1.1);
  float spiral = sin(atan(d.z, d.x + 1e-5)*2.0 + d.y*6.5 + n*1.5 - uFlow*2.2);
  float crest = smoothstep(mix(-0.35, 0.35, uFocus), 1.0, mix(current, spiral, uSwirl*0.85));

  float v = wave(clamp(1.0 - abs(d.y), 0.0, 1.0));
  float r = 1.0 + surface(d*0.8)*0.9*sway + crest*raise*(0.4 + uEnergy) + v*(0.02 + 0.10*crest*sway);
  vec3 p = d;
  float open = 0.0;
  if (uShape > 0.003) { // working: it holds a form, then refolds into the next one from top to bottom
    float from = floor(uShapePhase);
    float k = smoothstep(0.0, 1.0, (uShapePhase - from - 0.40 - 0.22*(0.5 - 0.5*rest.y))/0.38);
    vec4 built = mix(form(rest, from), form(rest, mod(from + 1.0, 4.0)), k);
    p = mix(p, turn(built.xyz), uShape);
    p.yz *= rot(0.32*uShape); // seen a little from above, so the torus shows its hole
    open = built.w*uShape;
  }
  p *= r;

  // Attention: the face that looks at you sinks into a funnel that turns and swallows the surface.
  float sink = 0.0;
  if (uPull > 0.01 && p.z > 0.0) {
    float away = length(p.xy);
    sink = uPull*exp(-away*away*4.5)*smoothstep(0.0, 0.5, p.z);
    p.xy *= rot(-sink*1.7)*(1.0 - 0.62*sink);
    p.z -= sink*0.75;
  }
  p.xy = rot(-uTilt)*(p.xy*uStretch);

  Piece o;
  o.p = p;
  o.crest = crest;
  o.voice = v;
  o.open = open;
  o.col = mix(uA, uB, smoothstep(-0.25, 0.25, n + 0.2*d.x));
  o.col = mix(o.col, uC, pow(crest, 3.0)*0.75);
  o.col *= mix(0.9 + 0.8*crest + v, 0.80, uLight);
  o.col = mix(o.col, uC, sink*0.5);
  float depth = p.z*0.5 + 0.5;
  o.alpha = mix(0.12, 1.0, smoothstep(0.1, 0.9, depth))*mix(quiet, 1.0, crest);
  o.alpha *= mix(smoothstep(0.62, 0.95, depth)*0.6, 1.0, uDetail); // no crumbs on an icon's outline
  return o;
}
vec2 project(vec3 p){ return p.xy*uRadius/(1.0 - p.z*0.22)*0.95 + uOffset; }
`;

/** Repeatable noise in 0..1, so an orb looks the same on every load. */
export function random(i: number, k: number): number {
  const x = Math.sin(i * 12.9898 + k * 78.233 + 1) * 43758.5453;
  return x - Math.floor(x);
}

/** Collects flat strips of quads: WebGL lines cannot be wider than a pixel. */
export class Strips {
  private readonly data = new Map<string, { size: number; values: number[] }>();
  private readonly index: number[] = [];
  private count = 0;

  /** One strip of `segments` quads; `at` gives the attributes for each step and side (-1 or 1). */
  add(segments: number, at: (step: number, side: number) => Record<string, readonly number[]>): void {
    for (let i = 0; i <= segments; i++) {
      for (const side of [-1, 1]) {
        for (const [name, values] of Object.entries(at(i / segments, side))) {
          let slot = this.data.get(name);
          if (slot === undefined) this.data.set(name, (slot = { size: values.length, values: [] }));
          slot.values.push(...values);
        }
        this.count++;
      }
      const v = this.count;
      if (i < segments) this.index.push(v - 2, v - 1, v, v, v - 1, v + 1);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    for (const [name, { size, values }] of this.data) g.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
    g.setIndex(this.index);
    return g;
  }
}

/** One mesh of many pieces, with as many of them as the size can show. */
export interface Layer {
  readonly mesh: Mesh;
  /** Fits the number and size of the pieces to a canvas of `px` device pixels. */
  fit(px: number): void;
  dispose(): void;
}

interface Fit {
  readonly count: number;
  readonly build: (count: number) => BufferGeometry;
  /** Size of one piece in device pixels. */
  readonly mote: number;
}

export function pieceLayer(vertexShader: string, fragmentShader: string, shared: Uniforms, fitTo: (px: number) => Fit): Layer {
  const uMote = { value: 1 };
  const material = new ShaderMaterial({
    vertexShader, fragmentShader, uniforms: { ...shared, uMote },
    depthTest: false, depthWrite: false, side: DoubleSide, forceSinglePass: true, ...OVER,
  });
  const sizes = new Map<number, BufferGeometry>();
  const mesh = new Mesh(undefined, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  return {
    mesh,
    fit(px) {
      const { count, build, mote } = fitTo(px);
      let g = sizes.get(count);
      if (g === undefined) sizes.set(count, (g = build(count)));
      mesh.geometry = g;
      uMote.value = mote;
    },
    dispose() {
      for (const g of sizes.values()) g.dispose();
      material.dispose();
    },
  };
}
