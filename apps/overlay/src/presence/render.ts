/**
 * Presence renderer (ADR-0023): orb, a preset character, or nothing (voice-only).
 * The orb is drawn on the GPU (gl-orb.ts) when it can be, over a CSS orb kept as the fallback.
 *
 * Mount once, then update(): only data attributes and the label change, so CSS
 * animations keep running smoothly between ticks. Built with createElement /
 * createElementNS and textContent only (no innerHTML).
 * DOM-only, no Tauri.
 */
import type { PresenceView } from "./state.js";
import type { PresencePref } from "./prefs.js";
import type { CharacterId } from "./presets.js";
import { CHARACTERS } from "./presets.js";
import { mountGlOrb, type GlOrbHandle } from "./gl-orb.js";

const SVG_NS = "http://www.w3.org/2000/svg";

type Attrs = Record<string, string | number>;

function svgEl(tag: string, attrs: Attrs, cls?: string): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (cls !== undefined) el.setAttribute("class", cls);
  return el;
}

// Gradient ids must be unique per document: onboarding shows several Embers at once.
let gradientSeq = 0;

function buildEmber(): SVGElement {
  const svg = svgEl("svg", { viewBox: "0 0 64 64", width: "100%", height: "100%" }, "char char-ember");
  const defs = svgEl("defs", {});
  const gradId = `ember-body-${++gradientSeq}`;
  const grad = svgEl("radialGradient", { id: gradId, cx: "50%", cy: "62%", r: "60%" });
  grad.appendChild(svgEl("stop", { offset: "0%", "stop-color": "#ffd27a" }));
  grad.appendChild(svgEl("stop", { offset: "55%", "stop-color": "#ff8a4c" }));
  grad.appendChild(svgEl("stop", { offset: "100%", "stop-color": "#e8466a" }));
  defs.appendChild(grad);
  svg.appendChild(defs);
  // Soft flame-drop body.
  svg.appendChild(
    svgEl(
      "path",
      {
        d: "M32 5 C38 15 52 24 52 40 C52 52 43 59 32 59 C21 59 12 52 12 40 C12 28 22 22 26 12 C28 17 30 19 32 20 C32 14 31 9 32 5 Z",
        fill: `url(#${gradId})`,
      },
      "char-body",
    ),
  );
  const eyes = svgEl("g", {}, "char-eyes");
  eyes.appendChild(svgEl("ellipse", { cx: 25, cy: 39, rx: 3, ry: 4, fill: "#2a1220" }));
  eyes.appendChild(svgEl("ellipse", { cx: 39, cy: 39, rx: 3, ry: 4, fill: "#2a1220" }));
  svg.appendChild(eyes);
  svg.appendChild(svgEl("ellipse", { cx: 32, cy: 48, rx: 3.5, ry: 1.6, fill: "#2a1220" }, "char-mouth"));
  svg.appendChild(svgEl("circle", { cx: 20, cy: 45, r: 2.6, fill: "#ff5a7a", opacity: 0.45 }));
  svg.appendChild(svgEl("circle", { cx: 44, cy: 45, r: 2.6, fill: "#ff5a7a", opacity: 0.45 }));
  return svg;
}

function buildBit(): SVGElement {
  const svg = svgEl("svg", { viewBox: "0 0 64 64", width: "100%", height: "100%" }, "char char-bit");
  svg.appendChild(svgEl("line", { x1: 32, y1: 6, x2: 32, y2: 15, stroke: "#9aa4b8", "stroke-width": 2.5, "stroke-linecap": "round" }));
  svg.appendChild(svgEl("circle", { cx: 32, cy: 6, r: 3.5, fill: "#7cc7ff" }, "char-antenna"));
  svg.appendChild(svgEl("rect", { x: 10, y: 15, width: 44, height: 40, rx: 12, fill: "#d9dee8" }, "char-body"));
  svg.appendChild(svgEl("rect", { x: 16, y: 22, width: 32, height: 24, rx: 7, fill: "#1b2030" }));
  const eyes = svgEl("g", {}, "char-eyes");
  eyes.appendChild(svgEl("rect", { x: 22, y: 29, width: 6, height: 7, rx: 2, fill: "#7cc7ff" }));
  eyes.appendChild(svgEl("rect", { x: 36, y: 29, width: 6, height: 7, rx: 2, fill: "#7cc7ff" }));
  svg.appendChild(eyes);
  svg.appendChild(svgEl("rect", { x: 28, y: 40, width: 8, height: 2.2, rx: 1.1, fill: "#7cc7ff" }, "char-mouth"));
  return svg;
}

const CHARACTER_BUILDERS: Readonly<Record<CharacterId, () => SVGElement>> = {
  ember: buildEmber,
  bit: buildBit,
};

function buildOrb(): HTMLElement {
  const orb = document.createElement("div");
  orb.className = "presence-orb";
  const core = document.createElement("div");
  core.className = "presence-orb-core";
  orb.appendChild(core);
  return orb;
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Upgrades a CSS orb to the GPU orb (gl-orb.ts) when the WebView can draw it, or returns null.
 * The CSS orb stays underneath as the fallback.
 */
function upgradeOrb(
  orb: HTMLElement,
  initial: PresenceView["state"],
  onDrawn: () => void,
  onStop: () => void,
): GlOrbHandle | null {
  const canvas = document.createElement("canvas");
  canvas.className = "presence-orb-gl";
  orb.appendChild(canvas);
  // If the view drops this orb, its GL context is freed; should it come back, the CSS orb shows.
  const gl = mountGlOrb(canvas, {
    initial,
    // Until the canvas has a frame, the CSS orb stays fully visible (no empty slot).
    onFirstDraw: () => {
      orb.classList.add("has-gl");
      onDrawn();
    },
    onStop: () => {
      orb.classList.remove("has-gl");
      canvas.remove();
      onStop();
    },
  });
  if (gl === null) {
    canvas.remove();
    return null;
  }
  return gl;
}

/**
 * When an orb is on the CSS fallback but could be on the GPU (the GPU dropped the context on
 * sleep or a GPU switch, the canvas sat detached, or Reduce motion was turned off), the
 * presence tries the GPU orb again while on screen: on an update, a level, a wake, or a timer
 * set when one of those came too soon. Each failure doubles the wait, from GL_RETRY_MIN_MS up
 * to GL_RETRY_MAX_MS; a drawn frame or a new look starts over.
 * An attempt fails when the orb can't be built (no WebGL, a shader the driver rejects, context
 * limits) or is lost before its first frame. After GL_MAX_FAILS failures in a row the presence
 * stays on the CSS orb; showing it again (wake) gives one more try, a new look starts over.
 */
const GL_RETRY_MIN_MS = 1_000;
const GL_RETRY_MAX_MS = 60_000;
const GL_MAX_FAILS = 8;
const RETRY_CHECK_MS = 500;

export interface PresenceHandle {
  readonly el: HTMLElement;
  /** Frees the GPU orb and listeners: views that re-render call it on the old presence. */
  destroy(): void;
  update(view: PresenceView): void;
  setPref(pref: PresencePref): void;
  /** Live audio level 0..1 (smoothed by the caller); 0 hands motion back to the CSS loops. */
  setLevel(level: number): void;
  /** Its window or strip was just shown: draw now instead of after the hidden-poll wait. */
  wake(): void;
}

/**
 * Mounts a presence element at the end of `host` and returns a handle.
 * `size` picks the CSS size variant: "sm" (status strip, 28px) or "lg" (onboarding, 72px).
 * `initialState` is the state it starts in (the GPU orb starts in that state's colours).
 */
export function mountPresence(
  host: HTMLElement,
  pref: PresencePref,
  size: "sm" | "lg" = "sm",
  initialState: PresenceView["state"] = "idle",
): PresenceHandle {
  const el = document.createElement("div");
  el.className = `presence presence-${size}`;
  const visual = document.createElement("div");
  visual.className = "presence-visual";
  visual.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "presence-label";
  label.setAttribute("aria-live", "polite");
  el.appendChild(visual);
  el.appendChild(label);
  host.appendChild(el);

  let orbGl: GlOrbHandle | null = null;
  let lastState: PresenceView["state"] = initialState;
  let lastLevel = 0;
  let destroyed = false;
  const clock = (): number => Date.now();
  let retryAt = 0; // no GPU attempt before this time
  let retryWait = GL_RETRY_MIN_MS;
  let glFails = 0; // failed attempts in a row
  let noGl = false; // too many failures: stay on the CSS orb (until shown again or a new look)
  let nextLevelRetry = 0; // per-frame levels look for a GPU retry at most this often
  let retryTimer: ReturnType<typeof setTimeout> | undefined; // a retry that was asked for too soon
  const backOff = (): void => {
    retryAt = clock() + retryWait;
    retryWait = Math.min(GL_RETRY_MAX_MS, retryWait * 2);
  };

  /** A GPU attempt that failed to build: wait longer, or give up after GL_MAX_FAILS. */
  const fail = (): void => {
    glFails++;
    if (glFails >= GL_MAX_FAILS) noGl = true;
    backOff();
  };
  /** Puts the GPU orb on the current CSS orb (kept as is, so its animation doesn't restart). */
  const tryGl = (orb: HTMLElement): void => {
    if (noGl || prefersReducedMotion()) return;
    let drawn = false;
    orbGl = upgradeOrb(
      orb,
      lastState,
      () => {
        drawn = true;
        glFails = 0; // a frame on screen: the next loss starts the back-off from the shortest wait
        retryAt = 0;
        retryWait = GL_RETRY_MIN_MS;
      },
      () => {
        orbGl = null; // stopped on its own: the CSS orb shows; retryGl() tries again later
        if (drawn) backOff();
        else fail(); // lost before any frame: counts toward the limit
      },
    );
    if (orbGl === null) fail();
    else orbGl.setLevel(lastLevel);
  };

  const mountOrb = (): void => {
    if (destroyed) return;
    const orb = buildOrb();
    visual.replaceChildren(orb);
    tryGl(orb);
  };

  /** Back to the GPU orb when it could be there, once due and this presence is on screen. */
  const retryGl = (): void => {
    if (destroyed || noGl || orbGl !== null || el.dataset.mode !== "orb") return;
    // On screen: connected, not inside a hidden strip or pill, and not hidden by CSS (the
    // palette is display:none while the voice pill shows).
    if (!el.isConnected || document.hidden || el.closest("[hidden]") !== null) return;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return;
    if (prefersReducedMotion()) return;
    const wait = retryAt - clock();
    if (wait > 0) {
      // Too soon: come back when due, so an idle palette (no more updates) still recovers.
      if (retryTimer === undefined) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          retryGl();
        }, wait);
      }
      return;
    }
    const orb = visual.querySelector<HTMLElement>(".presence-orb");
    if (orb !== null) tryGl(orb);
  };

  const setPref = (p: PresencePref): void => {
    if (destroyed) return;
    // Same orb again (settings echo, onboarding done): keep it, GPU or CSS, so there is no flash,
    // no new GL context, and a lost GPU orb keeps its retry budget (retryGl decides).
    const sameOrb = p.mode === "orb" && el.dataset.mode === "orb" && visual.querySelector(".presence-orb") !== null;
    el.dataset.mode = p.mode;
    if (p.mode === "character") el.dataset.character = p.character;
    else delete el.dataset.character;
    if (sameOrb) {
      visual.title = "";
      return;
    }
    orbGl?.destroy();
    orbGl = null;
    retryAt = 0;
    retryWait = GL_RETRY_MIN_MS;
    glFails = 0;
    noGl = false;
    if (p.mode === "orb") mountOrb();
    else if (p.mode === "character") visual.replaceChildren(CHARACTER_BUILDERS[p.character]());
    else visual.replaceChildren(); // voice-only: nothing on screen (ADR-0023 §1)
    visual.title = p.mode === "character" ? CHARACTERS[p.character].name : "";
  };

  const update = (view: PresenceView): void => {
    if (destroyed) return;
    el.dataset.state = view.state;
    lastState = view.state;
    // Reduce motion turned on while this presence was off screen: drop the GPU orb now.
    if (orbGl !== null && prefersReducedMotion()) {
      orbGl.destroy();
      orbGl = null;
      mountOrb();
    }
    retryGl();
    orbGl?.setState(view.state);
    // A strip shown with this update draws now, not after the hidden poll; a hidden one waits.
    if (orbGl !== null && el.closest("[hidden]") === null && el.checkVisibility?.() !== false) orbGl.wake();
    label.textContent = view.label;
    el.classList.toggle("has-label", view.label !== "");
  };

  const setLevel = (level: number): void => {
    if (destroyed) return;
    const v = Math.min(1, Math.max(0, level));
    el.style.setProperty("--p-level", v.toFixed(3));
    lastLevel = v;
    // Levels come every frame: look for a GPU retry at most every RETRY_CHECK_MS.
    if (v > 0 && clock() >= nextLevelRetry) {
      nextLevelRetry = clock() + RETRY_CHECK_MS;
      retryGl();
    }
    orbGl?.setLevel(v);
    el.classList.toggle("has-level", v > 0);
  };

  setPref(pref);
  update({ state: initialState, label: "", elapsedMs: 0 });
  // Reduce motion switched while Engine runs: rebuild the orb so it follows the setting.
  const onMotionPref = (): void => {
    // Off screen (a view may be re-rendering): leave it; its owner destroys it if it is gone.
    if (destroyed || !el.isConnected || el.dataset.mode !== "orb") return;
    orbGl?.destroy();
    orbGl = null;
    mountOrb();
  };
  let motionQuery: MediaQueryList | undefined;
  try {
    motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    motionQuery.addEventListener("change", onMotionPref);
  } catch {
    motionQuery = undefined; // no matchMedia (tests): nothing to follow
  }
  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    motionQuery?.removeEventListener("change", onMotionPref);
    orbGl?.destroy();
    orbGl = null;
    // If the element stays on screen, show the CSS orb rather than a dead canvas.
    visual.querySelector(".presence-orb-gl")?.remove();
    visual.querySelector(".presence-orb.has-gl")?.classList.remove("has-gl");
  }
  const wake = (): void => {
    if (destroyed) return;
    // Shown by the user (palette, pill): a presence that gave up gets one more try once its
    // back-off is due, so a GPU that recovered (or a window hidden through its tries) comes back.
    if (noGl) {
      noGl = false;
      glFails = GL_MAX_FAILS - 1;
    }
    retryGl();
    orbGl?.wake();
  };
  return { el, update, setPref, setLevel, wake, destroy };
}
