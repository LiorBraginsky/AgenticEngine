/**
 * The weave: wavy lines that run diagonally both ways around the globe and cross.
 *
 * They lie on the surface and ripple along it. Where dots or dashes take over, the lines fade out.
 */
import { BODY, type Layer, pieceLayer, Strips } from "./body.js";
import { COMMON } from "./glsl.js";
import type { Uniforms } from "./kit.js";
import type { BufferGeometry } from "three";

const VERT = /* glsl */ `
${BODY}
uniform float uWave, uWaveFreq;
varying vec3 vCol;
varying float vAlpha, vSide, vHalf;

Piece at(float t){ // position: longitude where the line crosses the equator, way it leans, side
  float depth = uWave*(1.0 - 0.45*uRelief); // for a voice the surface does the waving, so the lines ripple less
  float bumps = mix(1.0, uBumps, uRelief);
  float lat = (t - 0.5)*2.9;
  float lean = position.y;
  float ease = cos(lat);
  float v = wave(clamp(abs(lat)/1.45, 0.0, 1.0));
  float x = lat*uWaveFreq*bumps + lean*uFlow*2.4 + position.x*2.0; // neighbours ripple together, like cloth
  float ripple = mix(sin(x), asin(sin(x)*0.995)*0.9, uSharp); // grumpy waves have corners
  float lon = position.x + lean*lat*1.05 + ripple*depth*(1.0 + 1.5*v);
  // The ripple pushes along the surface in both directions, so it stays a wave at any slope.
  lat -= lean*ripple*depth*0.8*ease*(1.0 + 1.5*v);
  vec3 d = vec3(cos(lon)*cos(lat), sin(lat), sin(lon)*cos(lat));
  Piece o = place(d);
  o.alpha *= 1.0 - smoothstep(0.25, 0.75, abs(blot(d))); // lines make room for dots and dashes
  // Lines crowd together at the poles: let them fade there.
  o.alpha *= mix(smoothstep(0.02, 0.42, ease), 1.0, o.open);
  o.voice = v;
  return o;
}
attribute float along;
void main(){
  Piece o = at(along);
  vec2 here = project(o.p);
  vec2 way = project(at(along + 0.006).p) - here;
  vec2 normal = vec2(-way.y, way.x)/max(length(way), 1e-5);
  float w = uMote*(0.60 + 0.55*o.crest + 0.7*o.voice)*(0.75 + 0.45*o.p.z);
  vHalf = max(w, 0.9)*0.5 + 0.75; // three quarters of a pixel on each side for a soft edge
  vSide = position.z;
  gl_Position = vec4(here + normal*position.z*vHalf*uPx, 0.0, 1.0);
  vCol = o.col;
  vAlpha = o.alpha*min(1.0, w + 0.25);
}`;

const FRAG = /* glsl */ `
${COMMON}
varying vec3 vCol;
varying float vAlpha, vSide, vHalf;
void main(){
  float a = clamp((1.0 - abs(vSide))*vHalf/1.5, 0.0, 1.0)*vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = emit(vCol, a);
}`;

function geometry(each: number): BufferGeometry {
  const strips = new Strips();
  for (const lean of [-1, 1]) {
    for (let k = 0; k < each; k++) {
      strips.add(120, (step, side) => ({ position: [(k / each) * Math.PI * 2, lean, side], along: [step] }));
    }
  }
  return strips.build();
}

export function linesLayer(uniforms: Uniforms): Layer {
  return pieceLayer(VERT, FRAG, uniforms, (px) => ({
    count: Math.round(Math.min(36, 12 + px * 0.052) * 1.5),
    build: geometry,
    mote: Math.max(1.15, 0.85 + px * 0.0036) * 0.85,
  }));
}
