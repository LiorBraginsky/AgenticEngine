import { Motion, type State } from "./motion.js";
import { buf, H, holdPixels, OX, OY, W } from "./pixels.js";
import type { Activity, MagePose, MountMage, Tuning } from "./types.js";

const BODY = 108;
const BODY_PART = 0.625;
const MIDDLE_Y = 64;
const DISPLAY_FRAME_MS = 17;
const POLL_MS = 500;
const DETACHED_GIVE_UP_MS = 2000;
const MAX_CATCH_UP_MS = 500;

const known = (state: Activity): State => (state === "attention" ? "idle" : state);

export const mountAvatar: MountMage = (canvas, opts = {}) => {
  const ctx = canvas.getContext("2d");
  const sheet = document.createElement("canvas");
  sheet.width = W;
  sheet.height = H;
  const ink = sheet.getContext("2d");
  if (ctx === null || ink === null) return null;
  const release = holdPixels();
  const image = ink.createImageData(W, H);
  const pixels = new Uint32Array(image.data.buffer);

  const look: Tuning = { size: 1, speed: 1, ...opts.tuning };
  const motion = new Motion(known(opts.initial ?? "idle"), opts.place ?? "free");
  motion.setMuted(opts.muted ?? false);
  motion.settle();
  let reduced = opts.reducedMotion ?? false;
  let stale = true;
  let alive = true;
  let drawn = false;
  let inView = true;
  let last = performance.now();
  let detachedAt: number | undefined;
  let shown = "";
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
  const interval = (): number => motion.interval / Math.max(0.1, look.speed);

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
    if (!sized() || !inView) {
      askAfter(POLL_MS);
      return;
    }
    if (reduced) {
      if (stale || resized()) {
        motion.settle();
        draw();
      }
      askAfter(POLL_MS);
      return;
    }
    if (now - last > POLL_MS) {
      motion.settle();
      last = now;
      stale = true;
    }
    for (let step = interval(); now - last >= step - 2; step = interval()) {
      last += step;
      motion.tick();
      stale = true;
    }
    if (stale || resized()) draw();
    if (alive) askAfter(Math.max(0, last + interval() - performance.now() - DISPLAY_FRAME_MS / 2));
  }

  const measure = (): { w: number; h: number } => {
    const dpr = window.devicePixelRatio || 1;
    return { w: Math.max(1, Math.round(canvas.clientWidth * dpr)), h: Math.max(1, Math.round(canvas.clientHeight * dpr)) };
  };
  const resized = (): boolean => {
    const { w, h } = measure();
    return canvas.width !== w || canvas.height !== h;
  };

  function draw(): void {
    stale = false;
    const { w, h } = measure();
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      shown = "";
    }
    const { mirrored, middle } = motion.draw();
    const scale = Math.max(1, Math.round((Math.min(w, h) * BODY_PART * look.size) / BODY));
    const framing = [w, h, mirrored, middle, scale].join();
    if (framing === shown && pixels.every((c, i) => c === buf[i])) return;
    shown = framing;
    pixels.set(buf);
    ink!.putImageData(image, 0, 0);
    const side = mirrored ? -scale : scale;
    ctx!.setTransform(1, 0, 0, 1, 0, 0);
    ctx!.clearRect(0, 0, w, h);
    ctx!.imageSmoothingEnabled = false;
    ctx!.setTransform(side, 0, 0, scale, Math.round(w / 2) - (middle + OX) * side, Math.round(h / 2) - (MIDDLE_Y + OY) * scale);
    ctx!.drawImage(sheet, 0, 0);
    if (!drawn) {
      drawn = true;
      opts.onFirstDraw?.();
    }
  }

  function paint(from?: MagePose): void {
    if (!alive) return;
    const now = performance.now();
    if (from !== undefined && motion.restore(from.values)) last = now - Math.min(MAX_CATCH_UP_MS, Math.max(0, Date.now() - from.at));
    else if (now - last > POLL_MS) {
      motion.settle();
      last = now;
    }
    if (reduced) motion.settle();
    shown = "";
    if (sized()) draw();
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

  function destroy(): void {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener("visibilitychange", ask);
    sheet.width = sheet.height = 0;
    release();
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
      motion.state = next;
      changed();
    },
    setLevel: (level) => motion.setLevel(level),
    setMood() {},
    setTheme() {},
    setReducedMotion(on) {
      if (on === reduced) return;
      reduced = on;
      last = performance.now();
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
      last = performance.now();
      changed();
    },
    peek(on) {
      motion.peek(on);
      changed();
    },
    setVelocity(x, y) {
      motion.setVelocity(x, y);
      if (inView && !reduced) ask();
    },
    setGaze(x, y) {
      motion.setGaze(x, y);
    },
    setFigures(names) {
      motion.setFigures(names);
      changed();
    },
    nextFigure() {
      motion.nextFigure();
      changed();
    },
    play(act) {
      motion.play(act);
      changed();
    },
    tune(values) {
      Object.assign(look, values);
      changed();
    },
  };
};
