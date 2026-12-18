/**
 * Presence renderer (ADR-0023): the orb, or nothing (voice-only).
 * The orb is drawn on the GPU (gl-orb.ts) when it can be, over a CSS orb kept as the fallback.
 *
 * Mount once, then update(): only data attributes and the label change, so CSS
 * animations keep running smoothly between ticks. Built with createElement /
 * createElementNS and textContent only (no innerHTML).
 * DOM-only, no Tauri.
 */
import type { PresenceView } from "./state.js";
import type { PresencePref } from "./prefs.js";
import { mountGlOrb, type GlOrbHandle } from "./gl-orb.js";
import { mountAvatar, type MountAvatar } from "./avatar/index.js";

/** What draws the orb on the GPU: the avatar where it reads well, the shader orb elsewhere. */
export interface PresenceDeps {
  /** The avatar (presence/avatar). Tests pass a fake; null from it means "cannot draw here". */
  readonly mountAvatar?: MountAvatar;
}

/** Below this size the avatar is simplified to a blot of colour: the shader orb reads better. */
const AVATAR_SIZES: ReadonlySet<string> = new Set(["lg", "xl"]);

function darkTheme(): boolean {
  const pinned = document.documentElement.getAttribute("data-theme");
  if (pinned === "dark") return true;
  if (pinned === "light") return false;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return true;
  }
}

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
  avatar: MountAvatar | null,
): GlOrbHandle | null {
  // Each attempt gets its own canvas: one that gave a 2D context cannot give a WebGL one.
  const attempt = (mount: (canvas: HTMLCanvasElement, deps: Parameters<typeof mountGlOrb>[1]) => GlOrbHandle | null): GlOrbHandle | null => {
    const canvas = document.createElement("canvas");
    canvas.className = "presence-orb-gl";
    orb.appendChild(canvas);
    // If the view drops this orb, its GL context is freed; should it come back, the CSS orb shows.
    const gl = mount(canvas, {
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
    if (gl === null) canvas.remove();
    return gl;
  };
  if (avatar !== null) {
    const drawn = attempt((canvas, deps) => {
      const theme = (): "dark" | "light" => (darkTheme() ? "dark" : "light");
      try {
        const h = avatar(canvas, { ...deps, theme: theme() });
        if (h === null) return null;
        return {
          // Every update passes here: the avatar follows a theme switched while it is on screen.
          setState: (state) => { h.setTheme(theme()); h.setState(state); },
          setLevel: (level) => h.setLevel(level),
          wake: () => h.wake(),
          destroy: () => h.destroy(),
        };
      } catch {
        return null; // a driver that throws while building the scene: the shader orb gets its turn
      }
    });
    if (drawn !== null) return drawn;
  }
  return attempt(mountGlOrb);
}

/**
 * When an orb is on the CSS fallback but could be on the GPU (the GPU dropped the context on
 * sleep or a GPU switch, the canvas sat detached, or Reduce motion was turned off), the
 * presence tries the GPU orb again while on screen: on an update, a level, a wake, or a timer
 * set when one of those came too soon. Each failure doubles the wait, from GL_RETRY_MIN_MS up
 * to GL_RETRY_MAX_MS; an orb that ran GL_STABLE_MS or a new look starts over.
 * An attempt fails when the orb can't be built (no WebGL, a shader the driver rejects, context
 * limits) or is lost before its first frame. After GL_MAX_FAILS failures in a row the presence
 * stays on the CSS orb; showing it again (wake) gives one more try, a new look starts over.
 */
const GL_RETRY_MIN_MS = 1_000;
const GL_RETRY_MAX_MS = 60_000;
const GL_MAX_FAILS = 8;
/** An orb that drew and then ran this long before a loss is treated as having worked. */
const GL_STABLE_MS = 10_000;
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
 * `size` picks the CSS size variant: "sm" (status strip, 28px), "lg" (onboarding, 76px) or
 * "xl" (the companion, 140px). The large ones are drawn by the avatar (presence/avatar), the small
 * one by the shader orb.
 * `initialState` is the state it starts in (the GPU orb starts in that state's colours).
 */
export function mountPresence(
  host: HTMLElement,
  pref: PresencePref,
  size: "sm" | "lg" | "xl" = "sm",
  initialState: PresenceView["state"] = "idle",
  deps: PresenceDeps = {},
): PresenceHandle {
  const avatar = AVATAR_SIZES.has(size) ? (deps.mountAvatar ?? mountAvatar) : null;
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
    let drawnAt: number | undefined;
    orbGl = upgradeOrb(
      orb,
      lastState,
      () => { drawnAt = clock(); },
      () => {
        orbGl = null; // stopped on its own: the CSS orb shows; retryGl() tries again later
        if (drawnAt !== undefined && clock() - drawnAt >= GL_STABLE_MS) {
          // It ran a good while: a fresh loss (sleep, GPU switch) starts from the shortest wait.
          glFails = 0;
          retryWait = GL_RETRY_MIN_MS;
          backOff();
        } else {
          fail(); // lost before or soon after its first frame: counts toward the limit
        }
      },
      avatar,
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
    if (sameOrb) return;
    orbGl?.destroy();
    orbGl = null;
    retryAt = 0;
    retryWait = GL_RETRY_MIN_MS;
    glFails = 0;
    noGl = false;
    if (p.mode === "orb") mountOrb();
    else visual.replaceChildren(); // voice-only: nothing on screen (ADR-0023 §1)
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
