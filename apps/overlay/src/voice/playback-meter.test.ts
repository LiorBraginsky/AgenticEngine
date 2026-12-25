import { expect, test } from "bun:test";
import { PlaybackMeter, SAMPLE_MS } from "./playback-meter.js";

function setup() {
  let wall = 1000;
  let audio = 0;
  let tick: (() => void) | undefined;
  const meter = new PlaybackMeter({
    wall: () => wall,
    audio: () => audio,
    repeat: (fn) => {
      tick = fn;
      return () => { tick = undefined; };
    },
  });
  const pass = (wallMs: number, audioMs = wallMs): void => {
    wall += wallMs;
    audio += audioMs;
    tick?.();
  };
  return { meter, pass, sampling: () => tick !== undefined };
}

test("smooth playback counts no gap, no stall and no late page", () => {
  const t = setup();
  t.meter.queued(500, 0, 48_000);
  t.meter.queued(500, 0, 48_000);
  for (let i = 0; i < 5; i++) t.pass(SAMPLE_MS);
  expect(t.meter.take()).toEqual({ played_ms: 1000, gaps: 0, gap_ms: 0, stalls: 0, stall_ms: 0, page_late_ms: 0, sample_rate: 48_000 });
});

test("sound that came too late is a gap; silence before the first sound of a reply is not", () => {
  const t = setup();
  t.meter.queued(500, 3000, 48_000);
  t.meter.queued(500, 750, 48_000);
  t.meter.queued(500, 5, 48_000);
  expect(t.meter.take()).toMatchObject({ played_ms: 1500, gaps: 1, gap_ms: 750 });
});

test("an audio clock that falls behind is a stall, counted once, and jitter is not", () => {
  const t = setup();
  t.meter.queued(5000, 0, 48_000);
  t.pass(SAMPLE_MS);
  t.pass(SAMPLE_MS, SAMPLE_MS - 15);
  t.pass(SAMPLE_MS, SAMPLE_MS + 15);
  t.pass(SAMPLE_MS, SAMPLE_MS - 120);
  t.pass(SAMPLE_MS);
  t.pass(SAMPLE_MS);
  expect(t.meter.take()).toMatchObject({ stalls: 1, stall_ms: 120, page_late_ms: 0 });
});

test("the time the sound output needs to start is not a stall", () => {
  const t = setup();
  t.meter.queued(5000, 0, 48_000);
  t.pass(SAMPLE_MS, 0);
  t.pass(SAMPLE_MS, SAMPLE_MS - 60);
  t.pass(SAMPLE_MS);
  expect(t.meter.take()).toMatchObject({ stalls: 0, stall_ms: 0 });
});

test("a busy page is told apart from stalled sound", () => {
  const t = setup();
  t.meter.queued(5000, 0, 48_000);
  t.pass(SAMPLE_MS + 700);
  expect(t.meter.take()).toMatchObject({ stalls: 0, page_late_ms: 700 });
});

test("counters taken in the middle cover what has played; the rest goes to the next ones", () => {
  const t = setup();
  t.meter.queued(5000, 0, 48_000);
  t.pass(SAMPLE_MS);
  t.pass(SAMPLE_MS, SAMPLE_MS - 100);
  expect(t.meter.take(4000)).toMatchObject({ played_ms: 1000, stalls: 1 });
  expect(t.sampling()).toBe(true);
  t.pass(1000, 0);
  t.pass(SAMPLE_MS);
  expect(t.meter.take()).toMatchObject({ played_ms: 4000, stalls: 1, stall_ms: 1000 });
});

test("counters are given once, and sampling stops with them", () => {
  const t = setup();
  expect(t.meter.take()).toBeUndefined();
  t.meter.queued(500, 0, 48_000);
  expect(t.sampling()).toBe(true);
  expect(t.meter.take()).toBeDefined();
  expect(t.sampling()).toBe(false);
  expect(t.meter.take()).toBeUndefined();
  t.meter.queued(500, 0, 48_000);
  t.meter.drop();
  expect(t.sampling()).toBe(false);
});
