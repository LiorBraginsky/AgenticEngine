import { Body } from "./body.js";
import type { State } from "./data.js";
import { MAX_STEP_S, Motion } from "./motion.js";
import { joinStage } from "./stage.js";
import type { Activity, ChibiPose, MountChibi, Tuning } from "./types.js";

const CALM_FRAME_MS = 33;
const FRAME_MS = 12;
const DISPLAY_FRAME_MS = 17;
const POLL_MS = 500;
const DETACHED_GIVE_UP_MS = 2000;
const MAX_CATCH_UP_MS = 500;

const known = (state: Activity): State => (state === "attention" ? "idle" : state);

export const mountAvatar: MountChibi = (canvas, opts = {}) => {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  const onLost = (): void => stop();
  const stage = joinStage(onLost);
  if (stage === null) return null;

  const look: Tuning = { size: 1, speed: 1, ...opts.tuning };
  const motion = new Motion(known(opts.initial ?? "idle"), opts.place ?? "free");
  motion.setMuted(opts.muted ?? false);
  motion.settle();
  let body: Body | undefined;
  let reduced = opts.reducedMotion ?? false;
  let stale = true;
  let alive = true;
  let drawn = false;
  let inView = true;
  let last = performance.now();
  let detachedAt: number | undefined;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (alive && frame === 0) frame = requestAnimationFrame(onFrame);
  };
  const askAfter = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(ask, ms);
  };
  const sized = (): boolean => canvas.clientWidth > 0 && canvas.clientHeight > 0;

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
    if (!sized() || !inView || body === undefined) {
      askAfter(POLL_MS);
      return;
    }
    if (reduced) {
      if (stale || resized()) draw(0);
      askAfter(POLL_MS);
      return;
    }
    const gap = now - last;
    if (drawn && gap < (motion.calm ? CALM_FRAME_MS - 4 : FRAME_MS)) {
      ask();
      return;
    }
    last = now;
    if (gap > POLL_MS) body.settle();
    draw(Math.min(gap, 50));
    if (!alive) return;
    if (motion.calm) askAfter(CALM_FRAME_MS - DISPLAY_FRAME_MS);
    else ask();
  }

  const pixels = (): { w: number; h: number } => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return { w: Math.max(1, Math.round(canvas.clientWidth * dpr)), h: Math.max(1, Math.round(canvas.clientHeight * dpr)) };
  };
  const resized = (): boolean => {
    const { w, h } = pixels();
    return canvas.width !== w || canvas.height !== h;
  };

  function draw(ms: number): void {
    if (body === undefined) return;
    if (reduced) body.settle();
    else {
      for (let left = (ms / 1000) * look.speed; left > 0; left -= MAX_STEP_S) body.step(Math.min(left, MAX_STEP_S));
    }
    stale = false;
    const { w, h } = pixels();
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    body.draw(ctx!, look.size);
    if (!drawn) {
      drawn = true;
      opts.onFirstDraw?.();
    }
  }

  function paint(from?: ChibiPose): void {
    if (!alive) return;
    const now = performance.now();
    const gap = now - last;
    last = now;
    const restored = from !== undefined && motion.restore(from.values);
    if (body !== undefined && sized()) {
      if (restored) body.rest();
      else if (gap > POLL_MS && !reduced) body.settle();
      draw(restored ? Math.min(MAX_CATCH_UP_MS, Math.max(0, Date.now() - from.at)) : Math.min(gap, 50));
    }
    ask();
  }

  const changed = (): void => {
    stale = true;
    if (inView) ask();
  };

  const observer = new IntersectionObserver((entries) => {
    inView = entries[entries.length - 1]?.isIntersecting ?? true;
    if (inView) ask();
  });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", ask);

  async function start(): Promise<void> {
    await stage!.ready;
    if (!alive) return;
    body = new Body(stage!, motion);
    body.settle();
    last = performance.now();
    ask();
  }
  start().catch(() => stop());

  function destroy(): void {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange", ask);
    stage!.leave(onLost);
  }
  function stop(): void {
    if (!alive) return;
    destroy();
    opts.onStop?.();
  }

  ask();
  return {
    setState(state) {
      const next = known(state);
      if (next === motion.state) return;
      motion.setState(next);
      changed();
    },
    setLevel: (level) => motion.setLevel(level),
    setMood() {},
    setTheme() {},
    setReducedMotion(on) {
      if (on === reduced) return;
      reduced = on;
      changed();
    },
    wake: ask,
    pose: () => ({ at: Date.now() - Math.round(performance.now() - last), values: motion.snapshot() }),
    paint,
    destroy,
    setMuted(on) {
      motion.setMuted(on);
      changed();
    },
    setPlace(place) {
      motion.setPlace(place);
      changed();
    },
    peek(on) {
      motion.setPeek(on);
      changed();
    },
    setVelocity(x) {
      motion.setVelocity(x);
      if (inView && !reduced && !motion.calm) ask();
    },
    setGaze(x, y) {
      motion.setGaze(x, y);
      if (inView && !reduced) ask();
    },
    sleep(side) {
      motion.sleep(side === null ? 0 : side === "left" ? -1 : 1);
      changed();
    },
    play() {
      motion.doze();
      changed();
    },
    tune(values) {
      Object.assign(look, values);
      changed();
    },
  };
};
