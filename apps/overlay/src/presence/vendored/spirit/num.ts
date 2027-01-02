export const TAU = Math.PI * 2;
export const clamp = (x: number, min = 0, max = 1): number => Math.max(min, Math.min(max, x));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const ease = (a: number, b: number, x: number): number => {
  const k = clamp((x - a) / (b - a));
  return k * k * (3 - 2 * k);
};
export const chase = (rate: number, dt: number): number => 1 - Math.exp(-dt * rate);
