/**
 * mountAvatar: one canvas, one living orb.
 *
 * Frames are drawn only inside requestAnimationFrame, which the browser pauses in hidden
 * windows, so an avatar nobody sees costs nothing. Calm states run at 30 fps, small
 * calm ones at 20: the smaller the orb, the shorter the way a line moves between two frames.
 */
import { Motion } from "./motion.js";
import { joinStage } from "./stage.js";
import type { MountAvatar } from "./types.js";

const calmFrameMs = (cssPx: number): number => (cssPx <= 80 ? 50 : 33);
/** One display frame: a timer ends this much early and requestAnimationFrame does the rest. */
const DISPLAY_FRAME_MS = 17;
/** How often an off-screen avatar checks whether it is back. */
const POLL_MS = 500;
/** A canvas out of the document this long is gone for good. */
const DETACHED_GIVE_UP_MS = 2000;
const THEME_TAU_MS = 90;

export const mountAvatar: MountAvatar = (canvas, opts = {}) => {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  const stage = joinStage(() => stop());
  if (stage === null) return null;

  const motion = new Motion(opts.initial ?? "idle", Math.random());
  motion.reduced = opts.reducedMotion ?? false;
  let lightGoal = opts.theme === "light" ? 1 : 0;
  let light = lightGoal;
  let alive = true;
  let drawn = false;
  let last = performance.now();
  let detachedAt: number | undefined;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inView = true;

  const ask = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (frame === 0) frame = requestAnimationFrame(onFrame);
  };
  const askAfter = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(ask, ms);
  };

  function onFrame(): void {
    frame = 0;
    if (!alive) return;
    const now = performance.now();
    if (!canvas.isConnected) {
      detachedAt ??= now;
      if (now - detachedAt >= DETACHED_GIVE_UP_MS) stop();
      else askAfter(POLL_MS);
      return;
    }
    detachedAt = undefined;
    const size = Math.min(canvas.clientWidth, canvas.clientHeight);
    if (size === 0 || !inView) {
      askAfter(POLL_MS);
      return;
    }
    const gap = now - last;
    if (drawn && motion.calm && gap < calmFrameMs(size) - 4) {
      ask();
      return;
    }
    last = now;
    if (gap > POLL_MS) motion.settle(); // it was away: come back as it should be now
    const dt = Math.min(gap, 50);
    light += (lightGoal - light) * (1 - Math.exp(-dt / THEME_TAU_MS));

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    stage!.draw(ctx!, motion.step(dt / 1000), light, size);
    if (!drawn) {
      drawn = true;
      opts.onFirstDraw?.();
      if (!alive) return;
    }
    if (motion.calm) askAfter(calmFrameMs(size) - DISPLAY_FRAME_MS);
    else ask();
  }

  const wake = (): void => {
    if (alive) ask();
  };
  const observer = new IntersectionObserver((entries) => {
    inView = entries[entries.length - 1]?.isIntersecting ?? true;
    if (inView) wake();
  });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", wake);

  function destroy(): void {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange", wake);
    stage!.release();
  }
  function stop(): void {
    if (!alive) return;
    destroy();
    opts.onStop?.();
  }

  ask();
  return {
    setState(state) {
      motion.setState(state);
      if (inView) wake();
    },
    setLevel(level) {
      motion.setLevel(level);
      if (inView && level > 0.01) wake();
    },
    setMood(mood, intensity) {
      motion.setMood(mood, intensity);
      if (inView) wake();
    },
    setTheme(theme) {
      lightGoal = theme === "light" ? 1 : 0;
      if (inView) wake();
    },
    setReducedMotion(on) {
      motion.reduced = on;
      if (inView) wake();
    },
    wake,
    destroy,
  };
};
