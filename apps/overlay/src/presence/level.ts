export const ATTACK_MS = 40;
export const RELEASE_MS = 180;
export const STALE_AFTER_MS = 250;

export interface LevelModel {
  readonly value: number;
  readonly target: number;
  readonly targetAt: number;
}

export const SILENT: LevelModel = { value: 0, target: 0, targetAt: 0 };

export function receiveLevel(m: LevelModel, level: number, now: number): LevelModel {
  return { ...m, target: level, targetAt: now };
}

export function stepLevel(m: LevelModel, dtMs: number, now: number): LevelModel {
  const target = now - m.targetAt > STALE_AFTER_MS ? 0 : m.target;
  const tau = target > m.value ? ATTACK_MS : RELEASE_MS;
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  let value = m.value + (target - m.value) * k;
  if (value < 0.005) value = 0;
  return { ...m, value };
}

export function levelActive(m: LevelModel, now: number): boolean {
  return m.value > 0 || (now - m.targetAt <= STALE_AFTER_MS && m.target > 0);
}

export interface FrameClock {
  now(): number;
  request(cb: (t: number) => void): void;
}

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

export interface LevelTargets {
  orbVisible(): boolean;
  toOrb(level: number): void;
  toVoice(level: number): void;
}

export function createLevelRoute(to: LevelTargets): (level: number) => void {
  let told = 0;
  return (level) => {
    to.toVoice(level);
    if (level === told || (level > 0 && !to.orbVisible())) return;
    told = level;
    to.toOrb(level);
  };
}

export const rafClock: FrameClock = {
  now: () => performance.now(),
  request: (cb) => { requestAnimationFrame(cb); },
};
