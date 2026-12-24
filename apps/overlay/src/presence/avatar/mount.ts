import { Motion } from "./motion.js";
import { joinStage } from "./stage.js";
import type { OrbPose } from "./pose.js";
import type { MountAvatar } from "./types.js";

const calmFrameMs = (cssPx: number): number => (cssPx <= 80 ? 50 : 33);
const DISPLAY_FRAME_MS = 17;
const POLL_MS = 500;
const DETACHED_GIVE_UP_MS = 2000;
const THEME_TAU_MS = 90;
const MAX_CATCH_UP_MS = 500;

export const mountAvatar: MountAvatar = (canvas, opts = {}) => {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  const stage = joinStage(() => stop());
  if (stage === null) return null;

  const motion = new Motion(opts.initial ?? "idle", Math.random());
  motion.reduced = opts.reducedMotion ?? false;
  motion.gentle = opts.gentle ?? false;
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
    if (!drawn && !stage!.ready) {
      ask();
      return;
    }
    const gap = now - last;
    if (drawn && motion.calm && gap < calmFrameMs(size) - 4) {
      ask();
      return;
    }
    last = now;
    if (gap > POLL_MS) motion.settle();
    draw(Math.min(gap, 50), size);
    if (!alive) return;
    if (motion.calm) askAfter(calmFrameMs(size) - DISPLAY_FRAME_MS);
    else ask();
  }

  function draw(dt: number, size: number): void {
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
    }
  }

  function paint(from?: OrbPose): void {
    if (!alive) return;
    const size = Math.min(canvas.clientWidth, canvas.clientHeight);
    if (size === 0) return;
    const now = performance.now();
    const gap = now - last;
    last = now;
    if (from !== undefined && motion.restore(from.values)) {
      draw(Math.min(MAX_CATCH_UP_MS, Math.max(0, Date.now() - from.at)), size);
    } else {
      if (gap > POLL_MS) motion.settle();
      draw(Math.min(gap, 50), size);
    }
    wake();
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
    pose: () => ({ at: Date.now() - (performance.now() - last), values: motion.snapshot() }),
    paint,
    destroy,
  };
};
