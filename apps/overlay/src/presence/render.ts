import type { PresenceView } from "./state.js";
import type { PresencePref } from "./prefs.js";
import { mountGlOrb, type GlOrbHandle } from "./gl-orb.js";
import { mountAvatar, type MountAvatar } from "./avatar/index.js";
import type { OrbPose } from "./avatar/pose.js";

export interface PresenceDeps {
  readonly mountAvatar?: MountAvatar;
  readonly gentle?: boolean;
}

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

function upgradeOrb(
  orb: HTMLElement,
  initial: PresenceView["state"],
  onDrawn: () => void,
  onStop: () => void,
  avatar: MountAvatar | null,
  gentle: boolean,
): GlOrbHandle | null {
  const attempt = (mount: (canvas: HTMLCanvasElement, deps: Parameters<typeof mountGlOrb>[1]) => GlOrbHandle | null): GlOrbHandle | null => {
    const canvas = document.createElement("canvas");
    canvas.className = "presence-orb-gl";
    orb.appendChild(canvas);
    const gl = mount(canvas, {
      initial,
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
        const h = avatar(canvas, { ...deps, theme: theme(), gentle });
        if (h === null) return null;
        return {
          setState: (state) => { h.setTheme(theme()); h.setState(state); },
          setLevel: (level) => h.setLevel(level),
          wake: () => h.wake(),
          pose: () => h.pose(),
          paint: (from) => h.paint(from),
          destroy: () => h.destroy(),
        };
      } catch {
        return null;
      }
    });
    if (drawn !== null) return drawn;
  }
  return attempt(mountGlOrb);
}

const GL_RETRY_MIN_MS = 1_000;
const GL_RETRY_MAX_MS = 60_000;
const GL_MAX_FAILS = 8;
const GL_STABLE_MS = 10_000;
const RETRY_CHECK_MS = 500;

export interface PresenceHandle {
  readonly el: HTMLElement;
  destroy(): void;
  update(view: PresenceView): void;
  setPref(pref: PresencePref): void;
  setLevel(level: number): void;
  wake(): void;
  pose(): OrbPose | undefined;
  paint(from?: OrbPose): void;
}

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
  let retryAt = 0;
  let retryWait = GL_RETRY_MIN_MS;
  let glFails = 0;
  let noGl = false;
  let nextLevelRetry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const backOff = (): void => {
    retryAt = clock() + retryWait;
    retryWait = Math.min(GL_RETRY_MAX_MS, retryWait * 2);
  };

  const fail = (): void => {
    glFails++;
    if (glFails >= GL_MAX_FAILS) noGl = true;
    backOff();
  };
  const tryGl = (orb: HTMLElement): void => {
    if (noGl || prefersReducedMotion()) return;
    let drawnAt: number | undefined;
    orbGl = upgradeOrb(
      orb,
      lastState,
      () => { drawnAt = clock(); },
      () => {
        orbGl = null;
        if (drawnAt !== undefined && clock() - drawnAt >= GL_STABLE_MS) {
          glFails = 0;
          retryWait = GL_RETRY_MIN_MS;
          backOff();
        } else {
          fail();
        }
      },
      avatar,
      deps.gentle ?? false,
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

  const retryGl = (): void => {
    if (destroyed || noGl || orbGl !== null || el.dataset.mode !== "orb") return;
    if (!el.isConnected || document.hidden || el.closest("[hidden]") !== null) return;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return;
    if (prefersReducedMotion()) return;
    const wait = retryAt - clock();
    if (wait > 0) {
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
    else visual.replaceChildren();
  };

  const update = (view: PresenceView): void => {
    if (destroyed) return;
    el.dataset.state = view.state;
    lastState = view.state;
    if (orbGl !== null && prefersReducedMotion()) {
      orbGl.destroy();
      orbGl = null;
      mountOrb();
    }
    retryGl();
    orbGl?.setState(view.state);
    if (orbGl !== null && el.closest("[hidden]") === null && el.checkVisibility?.() !== false) orbGl.wake();
    label.textContent = view.label;
    el.classList.toggle("has-label", view.label !== "");
  };

  const setLevel = (level: number): void => {
    if (destroyed) return;
    const v = Math.min(1, Math.max(0, level));
    el.style.setProperty("--p-level", v.toFixed(3));
    lastLevel = v;
    if (v > 0 && clock() >= nextLevelRetry) {
      nextLevelRetry = clock() + RETRY_CHECK_MS;
      retryGl();
    }
    orbGl?.setLevel(v);
    el.classList.toggle("has-level", v > 0);
  };

  setPref(pref);
  update({ state: initialState, label: "", elapsedMs: 0 });
  const onMotionPref = (): void => {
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
    motionQuery = undefined;
  }
  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    motionQuery?.removeEventListener("change", onMotionPref);
    orbGl?.destroy();
    orbGl = null;
    visual.querySelector(".presence-orb-gl")?.remove();
    visual.querySelector(".presence-orb.has-gl")?.classList.remove("has-gl");
  }
  const wake = (): void => {
    if (destroyed) return;
    if (noGl) {
      noGl = false;
      glFails = GL_MAX_FAILS - 1;
    }
    retryGl();
    orbGl?.wake();
  };
  const paint = (from?: OrbPose): void => {
    wake();
    orbGl?.paint?.(from);
  };
  return { el, update, setPref, setLevel, wake, pose: () => orbGl?.pose?.(), paint, destroy };
}
