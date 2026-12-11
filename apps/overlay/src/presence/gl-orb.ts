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
// Spin integrated over time on the CPU (sum of spin*dt): t*uSpin would jump by t*(change in
// spin) when the state changes, a wild lurch once the overlay has run for a while.
uniform float uSpinT;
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
  float wob = (noise(vec3(dir*1.6, 0.9*(0.5*t + uSpinT))) - 0.5) * (0.035 + 0.10*uLevel) * (0.4+uEnergy);
  float Rw = R*(1.0+wob);
  float d = length(uv);
  float r = d / Rw;
  float halo = exp(-max(d-Rw,0.0)*(5.5-2.0*uLevel)) * (1.0 - smoothstep(0.8, 1.0, d)) * (0.22 + 0.35*uEnergy + 0.35*uLevel);
  vec3 haloCol = mix(uColA, uColB, 0.5+0.5*sin(t*0.7 + atan(uv.y, uv.x + 1e-5)));
  vec3 col = haloCol*halo; float alpha = halo;
  if (r < 1.0) {
    vec3 n = vec3(uv/Rw, sqrt(max(1.0 - r*r, 0.0)));
    vec3 q = n;
    q.xz *= rot(uSpinT*0.25 + uPhase);
    q.xy *= rot(t*0.11);
    vec3 w = vec3(fbm(q*1.3 + vec3(0.0,0.0,uSpinT*0.20)), fbm(q*1.3 + vec3(5.2,1.3,-uSpinT*0.17)), 0.0);
    float f = fbm(q*1.6 + w*1.6 + vec3(0.0, uSpinT*0.12, 0.0));
    float g = fbm(q*2.4 - w*1.2 + vec3(uSpinT*0.10, 0.0, 0.0));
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
  const uSpin = u("uSpin"), uSpinT = u("uSpinT"), uEnergy = u("uEnergy"), uLevel = u("uLevel");
  gl.uniform1f(u("uPhase"), Math.random() * Math.PI * 2);

  const now = deps.now ?? (() => performance.now());
  const raf = deps.raf ?? ((cb) => window.requestAnimationFrame(cb));
  const cancelRaf = deps.cancelRaf ?? ((id) => window.cancelAnimationFrame(id));
  const sleep = deps.sleep ?? ((cb, ms) => setTimeout(cb, ms));
  const cancelSleep = deps.cancelSleep ?? ((id) => clearTimeout(id));

  let target: OrbLook = ORB_LOOKS[deps.initial ?? "idle"];
  let look: OrbLook = target;
  let level = 0;
  let spinT = 0;
  const start = now();
  let last = start;
  let alive = true;
  let detachedSince: number | undefined;
  let lastDraw = -Infinity;
  let drawn = false;
  let offScreen = false; // the last frame found it hidden: state and level changes don't wake it
  let frame: number | undefined; // pending animation frame
  let backstop: ReturnType<typeof setTimeout> | undefined; // fires if that frame never comes
  let later: ReturnType<typeof setTimeout> | undefined; // calm or hidden wait before asking again

  /*
   * The loop draws only inside an animation frame: an rAF that fires proves the window is on
   * screen (WebKit pauses rAF in hidden windows, whether or not document.hidden says so).
   * - moving (voice level): ask for the next frame;
   * - calm: sleep half of CALM_FRAME_MS, then ask until it has passed (about 30 fps);
   * - hidden (document.hidden, zero size): wait HIDDEN_POLL_MS, then ask again.
   * Each ask arms a backstop: if no frame comes within HIDDEN_POLL_MS the window is treated as
   * hidden (colours jump to the current state) and a detached canvas still frees its context.
   */
  const clearPending = (): void => {
    if (frame !== undefined) cancelRaf(frame);
    if (backstop !== undefined) cancelSleep(backstop);
    if (later !== undefined) cancelSleep(later);
    frame = backstop = later = undefined;
  };
  const ask = (): void => {
    clearPending();
    frame = raf(onFrame);
    backstop = sleep(onBackstop, HIDDEN_POLL_MS);
  };
  const askAfter = (ms: number): void => {
    clearPending();
    later = sleep(ask, ms);
  };

  /** True when the canvas has been out of the document long enough to give up (and does so). */
  const gaveUpDetached = (): boolean => {
    if (canvas.isConnected) {
      detachedSince = undefined;
      return false;
    }
    const t = now();
    detachedSince ??= t;
    if (t - detachedSince < DETACHED_GIVE_UP_MS) return false;
    handle.destroy();
    deps.onStop?.();
    return true;
  };

  const onBackstop = (): void => {
    backstop = undefined;
    if (!alive || gaveUpDetached()) return;
    look = target; // not on screen: reappear in the current state's colours
    last = now();
    backstop = sleep(onBackstop, HIDDEN_POLL_MS); // the frame asked for is still pending
  };

  const onFrame = (): void => {
    frame = undefined;
    if (!alive || gaveUpDetached()) return;
    if (!canvas.isConnected) {
      offScreen = true;
      askAfter(HIDDEN_POLL_MS);
      return;
    }
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (document.hidden || cssW === 0 || cssH === 0) {
      offScreen = true;
      look = target;
      last = now();
      askAfter(HIDDEN_POLL_MS);
      return;
    }
    if (level < 0.01 && now() - lastDraw < CALM_FRAME_MS - 1) {
      ask(); // calm and too soon: the next frame lands on the ~33 ms mark
      return;
    }
    // Calm: sleep half a calm frame, then frames until CALM_FRAME_MS has passed (about 30 fps on
    // a 60 or 120 Hz display, two wakeups per drawn frame). Moving: every frame.
    offScreen = false;
    if (level < 0.01) askAfter(CALM_FRAME_MS / 2);
    else ask();
    const t = now();
    lastDraw = t;
    const dt = Math.min(0.05, (t - last) / 1000);
    look = approachLook(look, target, dt);
    spinT = (spinT + dt * look.spin) % 10_800; // same 3 h wrap as uTime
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
    gl.uniform1f(uSpinT, spinT);
    gl.uniform1f(uEnergy, look.energy);
    gl.uniform1f(uLevel, level);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!drawn) {
      drawn = true;
      deps.onFirstDraw?.(); // only now may the CSS orb step aside
    }
  };

  /** Shown again or something changed: ask for a frame now instead of after a wait. */
  const wake = (): void => {
    if (alive && later !== undefined) ask();
  };
  const onVisibility = (): void => wake();
  document.addEventListener("visibilitychange", onVisibility);
  // The orb is thrown away on a lost context (no preventDefault: we never restore it).
  const onLost = (): void => {
    if (!alive) return;
    handle.destroy();
    deps.onStop?.();
  };
  canvas.addEventListener("webglcontextlost", onLost);

  const handle: GlOrbHandle = {
    // A hidden orb (palette behind the voice pill gets levels every frame) stays on its slow
    // poll; showing it calls wake() or fires visibilitychange.
    setState(state) {
      target = ORB_LOOKS[state];
      if (!offScreen) wake();
    },
    setLevel(v) {
      level = Math.min(1, Math.max(0, v));
      if (level >= 0.01 && !offScreen) wake();
    },
    wake,
    destroy() {
      if (!alive) return;
      alive = false;
      clearPending();
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", onVisibility);
      if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
  ask();
  return handle;
}
