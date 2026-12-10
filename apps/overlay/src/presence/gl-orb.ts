/**
 * The GPU orb: one fragment shader draws a glassy sphere with a living, swirling inside, a
 * rim and a glow in the colours of the current presence state (orb-look.ts). The edge wobbles
 * and the orb swells with the live voice level. No assets, no dependencies.
 *
 * mountGlOrb() returns null when WebGL is missing (or throws), so the caller keeps the CSS
 * orb. The frame loop draws only while the canvas is in the document and the page is visible,
 * and destroy() releases the GL context.
 */
import { approachLook, ORB_LOOKS, type OrbLook } from "./orb-look.js";
import type { PresenceState } from "./state.js";

const VERT = "attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }";

const FRAG = `
precision highp float;
uniform vec2 uRes; uniform float uTime;
uniform vec3 uColA; uniform vec3 uColB; uniform vec3 uColC;
uniform float uSpin; uniform float uEnergy; uniform float uLevel; uniform float uPhase;
mat2 rot(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }
float hash(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x), mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x), mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<4;i++){ s+=a*noise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
void main(){
  vec2 uv = (gl_FragCoord.xy*2.0 - uRes) / min(uRes.x, uRes.y);
  float t = uTime;
  float R = 0.60 * (1.0 + 0.10*uLevel + 0.018*sin(t*1.6)*(1.0-uLevel));
  vec2 dir = normalize(uv + 1e-5);
  float wob = (noise(vec3(dir*1.6, t*0.9*(0.5+uSpin))) - 0.5) * (0.035 + 0.10*uLevel) * (0.4+uEnergy);
  float Rw = R*(1.0+wob);
  float d = length(uv);
  float r = d / Rw;
  float halo = exp(-max(d-Rw,0.0)*(5.5-2.0*uLevel)) * (1.0 - smoothstep(0.8, 1.0, d)) * (0.22 + 0.35*uEnergy + 0.35*uLevel);
  vec3 haloCol = mix(uColA, uColB, 0.5+0.5*sin(t*0.7 + atan(uv.y,uv.x)));
  vec3 col = haloCol*halo; float alpha = halo;
  if (r < 1.0) {
    vec3 n = vec3(uv/Rw, sqrt(max(1.0 - r*r, 0.0)));
    vec3 q = n;
    q.xz *= rot(t*0.25*uSpin + uPhase);
    q.xy *= rot(t*0.11);
    vec3 w = vec3(fbm(q*1.3 + vec3(0.0,0.0,t*0.20*uSpin)), fbm(q*1.3 + vec3(5.2,1.3,-t*0.17*uSpin)), 0.0);
    float f = fbm(q*1.6 + w*1.6 + vec3(0.0, t*0.12*uSpin, 0.0));
    float g = fbm(q*2.4 - w*1.2 + vec3(t*0.10*uSpin, 0.0, 0.0));
    vec3 c = mix(uColA, uColB, smoothstep(0.28, 0.70, f));
    c = mix(c, uColC, smoothstep(0.48, 0.80, g) * 0.75);
    c += uColC * pow(smoothstep(0.50, 0.78, f), 2.0) * (0.35 + 0.5*uEnergy);
    float fres = pow(1.0 - n.z, 2.2);
    c *= 0.50 + 0.65*n.z;
    c += mix(uColB, vec3(1.0), 0.35) * fres * 0.85;
    vec3 L = normalize(vec3(-0.45, 0.65, 0.75));
    c += vec3(1.0) * pow(max(dot(reflect(-L, n), vec3(0,0,1)), 0.0), 36.0) * 0.55;
    c += uColC * exp(-d*d*9.0/(R*R)) * (0.25 + 0.35*uLevel);
    float a = 1.0 - smoothstep(0.975, 1.0, r); // edges in order: reversed ones are undefined in GLSL ES
    col = c*a + col*(1.0-a);
    alpha = a + alpha*(1.0-a);
  }
  if (uSpin > 1.0) {
    float ang = t*2.4;
    float spark = exp(-length(uv - vec2(cos(ang), sin(ang))*R*1.22)*28.0) * (uSpin-1.0) * 1.4;
    col += uColC * spark; alpha = max(alpha, spark);
  }
  alpha = clamp(alpha, 0.0, 1.0);
  gl_FragColor = vec4(min(col, vec3(alpha)), alpha); // premultiplied: colour never above alpha
}`;

export interface GlOrbHandle {
  setState(state: PresenceState): void;
  /** Live voice level 0..1 (already smoothed by the caller). */
  setLevel(level: number): void;
  /** The orb may be visible again (its view was shown): draw now rather than at the next poll. */
  wake(): void;
  destroy(): void;
}

export interface GlOrbDeps {
  /** Look to start from (the presence's current state), so a re-mount doesn't flash idle. */
  readonly initial?: PresenceState;
  /**
   * Called once if the orb gives up on its own: the canvas left the document for
   * DETACHED_GIVE_UP_MS, or the GPU dropped the context (GPU switch, sleep, driver reset).
   * The caller shows its fallback again.
   */
  readonly onStop?: () => void;
  /** After the first frame is on the canvas: the caller hides its fallback only then. */
  readonly onFirstDraw?: () => void;
  readonly now?: () => number;
  readonly raf?: (cb: (t: number) => void) => number;
  readonly cancelRaf?: (id: number) => void;
  readonly sleep?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly cancelSleep?: (id: ReturnType<typeof setTimeout>) => void;
}

/** A canvas out of the document this long frees its GL context (views that re-render drop old ones). */
export const DETACHED_GIVE_UP_MS = 2_000;

/** Without a voice level the orb only drifts: about 30 frames a second is enough (battery). */
export const CALM_FRAME_MS = 33;

/** How often a hidden or detached orb checks whether it is back (or gone for good). */
export const HIDDEN_POLL_MS = 500;

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (s === null) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return gl.getShaderParameter(s, gl.COMPILE_STATUS) === true ? s : null;
}

function getGl(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  try {
    const ctx = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: true });
    return ctx instanceof WebGLRenderingContext ? ctx : null;
  } catch {
    return null; // a DOM without WebGL (tests, locked-down WebView) may throw instead of returning null
  }
}

/** Starts the orb on `canvas`, or returns null when this WebView cannot draw it. */
export function mountGlOrb(canvas: HTMLCanvasElement, deps: GlOrbDeps = {}): GlOrbHandle | null {
  if (typeof WebGLRenderingContext === "undefined") return null;
  const gl = getGl(canvas);
  if (gl === null) return null;
  // A failed build still holds a context: free it now, WebKit caps live contexts per page.
  const giveUp = (): null => {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  };
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const prog = gl.createProgram();
  if (vs === null || fs === null || prog === null) return giveUp();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (gl.getProgramParameter(prog, gl.LINK_STATUS) !== true) return giveUp();
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(prog, name);
  const uRes = u("uRes"), uTime = u("uTime"), uA = u("uColA"), uB = u("uColB"), uC = u("uColC");
  const uSpin = u("uSpin"), uEnergy = u("uEnergy"), uLevel = u("uLevel");
  gl.uniform1f(u("uPhase"), Math.random() * Math.PI * 2);

  const now = deps.now ?? (() => performance.now());
  const raf = deps.raf ?? ((cb) => window.requestAnimationFrame(cb));
  const cancelRaf = deps.cancelRaf ?? ((id) => window.cancelAnimationFrame(id));
  const sleep = deps.sleep ?? ((cb, ms) => setTimeout(cb, ms));
  const cancelSleep = deps.cancelSleep ?? ((id) => clearTimeout(id));

  let target: OrbLook = ORB_LOOKS[deps.initial ?? "idle"];
  let look: OrbLook = target;
  let level = 0;
  const start = now();
  let last = start;
  let frame = 0;
  let alive = true;
  let detachedSince: number | undefined;
  let lastDraw = -Infinity;
  let wait: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let drawn = false;

  /**
   * Visible and moving: the next animation frame, with a timer as a backstop because WebKit
   * pauses rAF in a hidden window (whichever fires first runs). Calm: a timer at ~30 fps.
   * Hidden, zero-size or detached: a cheap check every HIDDEN_POLL_MS.
   */
  const schedule = (mode: "frame" | "calm" | "poll", ms: number = HIDDEN_POLL_MS): void => {
    polling = mode === "poll";
    if (mode === "frame") frame = raf(draw);
    wait = sleep(draw, mode === "calm" ? ms : HIDDEN_POLL_MS);
  };

  const draw = (): void => {
    if (!alive) return;
    cancelRaf(frame);
    if (wait !== undefined) cancelSleep(wait);
    wait = undefined;
    if (!canvas.isConnected) {
      const t = now();
      detachedSince ??= t;
      last = t;
      if (t - detachedSince >= DETACHED_GIVE_UP_MS) {
        handle.destroy();
        deps.onStop?.();
        return;
      }
      schedule("poll");
      return;
    }
    detachedSince = undefined;
    if (document.hidden) {
      look = target; // reappear in the current state's colours
      last = now();
      schedule("poll");
      return;
    }
    // Calm and drawn recently: wait out the rest of the frame before touching layout or the GPU.
    const since = now() - lastDraw;
    if (level < 0.01 && since < CALM_FRAME_MS - 1) {
      schedule("calm", CALM_FRAME_MS - since);
      return;
    }
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    // A hidden ancestor (display:none strip or pill): nothing to draw.
    if (cssW === 0) {
      look = target;
      last = now();
      schedule("poll");
      return;
    }
    schedule(level < 0.01 ? "calm" : "frame", CALM_FRAME_MS);
    const t = now();
    lastDraw = t;
    look = approachLook(look, target, Math.min(0.05, (t - last) / 1000));
    last = t;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uRes, w, h);
    // Wrapped every 3 h: a float32 clock past ~10^5 s steps visibly (the overlay runs for days);
    // the wrap itself is one small jump in the swirl every 3 hours.
    gl.uniform1f(uTime, ((t - start) / 1000) % 10_800);
    gl.uniform3f(uA, look.a[0], look.a[1], look.a[2]);
    gl.uniform3f(uB, look.b[0], look.b[1], look.b[2]);
    gl.uniform3f(uC, look.c[0], look.c[1], look.c[2]);
    gl.uniform1f(uSpin, look.spin);
    gl.uniform1f(uEnergy, look.energy);
    gl.uniform1f(uLevel, level);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!drawn) {
      drawn = true;
      deps.onFirstDraw?.(); // only now may the CSS orb step aside
    }
  };

  /** Shown again (or a new state while waiting): draw now instead of at the next poll. */
  const wake = (): void => {
    if (alive && polling) draw();
  };
  const onVisibility = (): void => wake();
  document.addEventListener("visibilitychange", onVisibility);
  const onLost = (e: Event): void => {
    e.preventDefault();
    if (!alive) return;
    handle.destroy();
    deps.onStop?.();
  };
  canvas.addEventListener("webglcontextlost", onLost);

  const handle: GlOrbHandle = {
    setState(state) {
      target = ORB_LOOKS[state];
      wake();
    },
    setLevel(v) {
      level = Math.min(1, Math.max(0, v));
      if (level > 0) wake();
    },
    wake,
    destroy() {
      if (!alive) return;
      alive = false;
      cancelRaf(frame);
      if (wait !== undefined) cancelSleep(wait);
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", onVisibility);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
  schedule("frame");
  return handle;
}
