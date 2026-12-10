/**
 * Audio-level smoothing for the presence visual (DOM-free, clock-injected).
 * Fast attack, slower release, so the orb/mouth follows speech without flicker.
 * A level that stops arriving fades out on its own (STALE_AFTER_MS).
 */
export const ATTACK_MS = 40;
export const RELEASE_MS = 180;
export const STALE_AFTER_MS = 250;

export interface LevelModel {
  readonly value: number;     // what is shown, 0..1
  readonly target: number;    // last received level
  readonly targetAt: number;  // when it was received
}

export const SILENT: LevelModel = { value: 0, target: 0, targetAt: 0 };

export function receiveLevel(m: LevelModel, level: number, now: number): LevelModel {
  return { ...m, target: level, targetAt: now };
}

/** Advance the shown value by dtMs toward the (possibly stale) target. */
export function stepLevel(m: LevelModel, dtMs: number, now: number): LevelModel {
  const target = now - m.targetAt > STALE_AFTER_MS ? 0 : m.target;
  const tau = target > m.value ? ATTACK_MS : RELEASE_MS;
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  let value = m.value + (target - m.value) * k;
  if (value < 0.005) value = 0;
  return { ...m, value };
}

/** True while there is something to animate. */
export function levelActive(m: LevelModel, now: number): boolean {
  return m.value > 0 || (now - m.targetAt <= STALE_AFTER_MS && m.target > 0);
}

/** Frame scheduling, injectable for tests (requestAnimationFrame in the app). */
export interface FrameClock {
  now(): number;
  request(cb: (t: number) => void): void;
}

/**
 * Drives one presence visual from raw levels: smooths per frame and runs only while there is
 * something to show. Used by every window that shows a presence (widget card, palette).
 */
export function createLevelDriver(show: (value: number) => void, clock: FrameClock): (level: number) => void {
  let model: LevelModel = SILENT;
  let running = false;
  let last = 0;
  const frame = (t: number): void => {
    model = stepLevel(model, last === 0 ? 16 : t - last, clock.now());
    last = t;
    show(model.value);
    if (levelActive(model, clock.now())) clock.request(frame);
    else { running = false; last = 0; }
  };
  return (level: number): void => {
    model = receiveLevel(model, level, clock.now());
    if (!running) { running = true; clock.request(frame); }
  };
}

export const rafClock: FrameClock = {
  now: () => performance.now(),
  request: (cb) => { requestAnimationFrame(cb); },
};
