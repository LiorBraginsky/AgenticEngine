/**
 * The blots: patches that wander over the globe, where the lines give way to dots or to dashes.
 *
 * Every piece is a short round-ended stroke with its own slot on the sphere. A dot has no length,
 * a dash follows the stream. Outside the blots a piece has no size and costs no pixels.
 */
import { BODY, type Layer, pieceLayer, random, Strips } from "./body.js";
import { COMMON } from "./glsl.js";
import type { Uniforms } from "./kit.js";
import type { BufferGeometry } from "three";

const VERT = /* glsl */ `
${BODY}
attribute vec4 seed;
attribute vec4 slot; // latitude (as y), longitude, its share of the line, gap to the next line
varying vec3 vCol;
varying float vAlpha, vAlong, vLength, vAcross, vHalf;

vec3 dir(float y, float a){ return vec3(cos(a)*sqrt(max(1.0 - y*y, 0.0)), y, sin(a)*sqrt(max(1.0 - y*y, 0.0))); }

vec3 at(float t, bool isDot){ // t: -0.5 .. 0.5 along the stroke
  float y = clamp(slot.x + slot.w*(seed.x - 0.5), -0.995, 0.995);
  float a = slot.y + slot.z*(seed.z - 0.5);
  vec3 d = dir(y, a);
  if (isDot) return d;
  vec3 stream = vec3(sin(d.y*2.6 + uFlow*0.7), 1.1, cos(d.x*2.6 - uFlow*0.6));
  return normalize(d + normalize(cross(d, stream))*t*(0.17 + 0.13*uSwirl));
}

void main(){ // position: step 0..1 along, side -1 or 1
  float b = blot(dir(slot.x, slot.y));
  bool isDot = b > 0.0;
  // One after another they grow from nothing at the shore of a blot.
  float grown = smoothstep(0.35 + 0.3*seed.w, 0.65 + 0.35*seed.w, abs(b));
  if (grown <= 0.0) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }

  Piece o = place(at(position.x - 0.5, isDot));
  vec2 here = project(o.p);
  vec2 way = vec2(1.0, 0.0);
  float len = 0.0;
  if (!isDot) {
    way = project(place(at(0.5, false)).p) - project(place(at(-0.5, false)).p);
    len = length(way);
    way = len > 0.05*uPx ? way/len : vec2(1.0, 0.0);
  }

  float dotSize = uMote*(0.55 + 0.25*seed.z + 0.55*o.crest)*(1.0 + 0.6*o.voice);
  float dashSize = uMote*(0.20 + 0.42*o.crest + 0.25*o.voice)*0.62;
  float size = (isDot ? dotSize : dashSize)*(0.82 + 0.33*o.p.z);
  float half_ = max(size*grown, 1.1)*0.5;
  float reach = half_ + 0.75;
  // Room for round ends.
  float end = (position.x*2.0 - 1.0)*step(0.49, abs(position.x - 0.5))*reach;

  vHalf = half_;
  vLength = len/uPx;
  vAlong = position.x*vLength + end;
  vAcross = position.y*reach;
  gl_Position = vec4(here + (way*end + vec2(-way.y, way.x)*vAcross)*uPx, 0.0, 1.0);
  vCol = o.col;
  float twinkle = 0.75 + 0.25*sin(seed.w*40.0 + uTime*(1.0 + 2.0*seed.z));
  vAlpha = o.alpha*(isDot ? twinkle : 1.0)*grown;
}`;

const FRAG = /* glsl */ `
${COMMON}
varying vec3 vCol;
varying float vAlpha, vAlong, vLength, vAcross, vHalf;
void main(){
  float d = length(vec2(max(max(-vAlong, vAlong - vLength), 0.0), vAcross));
  float a = clamp(vHalf - d + 0.5, 0.0, 1.0)*vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = emit(vCol, a);
}`;

/** Strokes laid head to tail along latitude lines, as dense at the poles as at the equator. */
function geometry(count: number): BufferGeometry {
  const lines = Math.round(Math.min(44, 13 + ((count - 160) / 8.5) * 0.075));
  const strips = new Strips();
  const latitude = (line: number): number => (line - (lines - 1) / 2) * (3 / lines);
  let around = 0;
  for (let l = 0; l < lines; l++) around += Math.cos(latitude(l));
  let i = 0;
  for (let l = 0; l < lines; l++) {
    const phi = latitude(l);
    const n = Math.max(3, Math.round((count * Math.cos(phi)) / around));
    const share = (Math.PI * 2) / n;
    for (let k = 0; k < n; k++, i++) {
      const seed = [random(i, 0), random(i, 1), random(i, 2), random(i, 3)];
      const slot = [Math.sin(phi), k * share, share, (3 / lines) * Math.cos(phi)];
      strips.add(3, (step, side) => ({ position: [step, side, 0], seed, slot }));
    }
  }
  return strips.build();
}

export function blotsLayer(uniforms: Uniforms): Layer {
  return pieceLayer(VERT, FRAG, uniforms, (px) => {
    const count = Math.round(Math.min(5000, 160 + px * 8.5));
    return { count, build: geometry, mote: Math.max(1.8, (px * 0.72) / Math.sqrt(count)) };
  });
}
