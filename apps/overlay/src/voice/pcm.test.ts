import { test, expect } from "bun:test";
import {
  createDownsampler,
  createFramer,
  decodePcm16LE,
  encodePcm16LE,
  floatToInt16,
  int16ToFloat,
} from "./pcm.js";

test("floatToInt16 maps the full range and clamps out-of-range samples", () => {
  const out = floatToInt16(Float32Array.from([0, 1, -1, 0.5, -0.5, 2, -3]));
  expect(Array.from(out)).toEqual([0, 32767, -32768, 16384, -16384, 32767, -32768]);
});

test("int16ToFloat inverts floatToInt16 within one LSB", () => {
  const src = Float32Array.from([0, 0.25, -0.25, 0.9, -0.9]);
  const back = int16ToFloat(floatToInt16(src));
  src.forEach((v, i) => expect(Math.abs((back[i] ?? 0) - v)).toBeLessThan(1 / 16384));
  expect(int16ToFloat(Int16Array.from([-32768]))[0]).toBe(-1);
});

test("encodePcm16LE / decodePcm16LE are little-endian and round-trip", () => {
  const s = Int16Array.from([1, -2, 0x1234, -32768, 32767]);
  const buf = encodePcm16LE(s);
  const bytes = new Uint8Array(buf);
  expect(bytes[0]).toBe(1); // low byte first
  expect(bytes[1]).toBe(0);
  expect(bytes[4]).toBe(0x34);
  expect(bytes[5]).toBe(0x12);
  expect(Array.from(decodePcm16LE(buf))).toEqual(Array.from(s));
  // A trailing odd byte is dropped, not misread.
  expect(decodePcm16LE(new Uint8Array([1, 0, 9]).buffer).length).toBe(1);
});

test("createDownsampler 48k→16k keeps one sample in three and the right length", () => {
  const down = createDownsampler(48_000, 16_000);
  const ramp = Float32Array.from({ length: 4800 }, (_, i) => i / 4800);
  const out = down(ramp);
  expect(out.length).toBe(1600);
  expect(out[0]).toBeCloseTo(0, 6);
  expect(out[1]).toBeCloseTo(3 / 4800, 6);
  expect(out[100]).toBeCloseTo(300 / 4800, 6);
});

test("createDownsampler 44.1k→16k is continuous across small blocks (no drift, no seam)", () => {
  const n = 44_100;
  const signal = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / 44_100));
  const whole = createDownsampler(44_100, 16_000)(signal);

  const streamed = createDownsampler(44_100, 16_000);
  const parts: number[] = [];
  for (let off = 0; off < n; off += 128) parts.push(...streamed(signal.subarray(off, off + 128)));

  // Streaming yields the same samples as one-shot processing (block boundaries are invisible).
  expect(Math.abs(parts.length - whole.length)).toBeLessThanOrEqual(1);
  for (let i = 0; i < Math.min(parts.length, whole.length); i++) {
    expect(Math.abs((parts[i] ?? 0) - (whole[i] ?? 0))).toBeLessThan(1e-6);
  }
  // One second in ≈ 16000 samples out.
  expect(Math.abs(parts.length - 16_000)).toBeLessThanOrEqual(1);
  // Linear interpolation of a known point: output k sits at input k*44100/16000.
  const k = 1234;
  const pos = (k * 44_100) / 16_000;
  const i = Math.floor(pos);
  const expected = (signal[i] ?? 0) + ((signal[i + 1] ?? 0) - (signal[i] ?? 0)) * (pos - i);
  expect(parts[k]).toBeCloseTo(expected, 5);
});

test("createDownsampler at equal rates copies, and rejects upsampling", () => {
  const same = createDownsampler(16_000, 16_000);
  const x = Float32Array.from([0.1, 0.2]);
  const y = same(x);
  expect(Array.from(y)).toEqual(Array.from(x));
  expect(y).not.toBe(x);
  expect(() => createDownsampler(16_000, 24_000)).toThrow();
});

test("createFramer emits exact fixed-size frames across uneven pushes", () => {
  const frames: number[][] = [];
  const f = createFramer(4, (fr) => frames.push(Array.from(fr)));
  f.push(Int16Array.from([1, 2, 3]));
  expect(frames).toEqual([]);
  f.push(Int16Array.from([4, 5, 6, 7, 8, 9, 10]));
  expect(frames).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
  f.reset();
  f.push(Int16Array.from([11, 12, 13, 14]));
  expect(frames.at(-1)).toEqual([11, 12, 13, 14]);
});
