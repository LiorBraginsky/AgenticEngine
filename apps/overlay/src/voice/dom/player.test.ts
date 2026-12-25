import { afterEach, beforeEach, expect, test } from "bun:test";
import { SpeechPlayer } from "../player.js";

const g = globalThis as Record<string, unknown>;
const saved = g["AudioContext"];
const made: FakeContext[] = [];

class FakeContext {
  state = "running";
  currentTime = 0;
  sampleRate = 48_000;
  starts: number[] = [];
  destination = {};
  constructor() {
    made.push(this);
  }
  createBuffer(_channels: number, length: number, rate: number) {
    return { duration: length / rate, getChannelData: () => new Float32Array(length) };
  }
  createBufferSource() {
    return { connect() {}, disconnect() {}, stop() {}, start: (at: number) => { this.starts.push(at); } };
  }
  close(): Promise<void> {
    this.state = "closed";
    return Promise.resolve();
  }
}

beforeEach(() => { g["AudioContext"] = FakeContext; });
afterEach(() => { g["AudioContext"] = saved; });

const HALF_SECOND = new Int16Array(12_000);

test("sound queued in time plays back to back; sound that comes after the queue ran dry is counted as a gap", () => {
  const p = new SpeechPlayer();
  const ctx = made.at(-1)!;
  p.enqueue(HALF_SECOND);
  p.enqueue(HALF_SECOND);
  expect(ctx.starts[1]! - ctx.starts[0]!).toBeCloseTo(0.5, 6);
  ctx.currentTime = 2.03;
  p.enqueue(HALF_SECOND);
  expect(p.takeCounters()).toMatchObject({ played_ms: 970, gaps: 1, gap_ms: 1030, sample_rate: 48_000 });
  p.close();
});

test("a wait for the next words is not a gap; only the time from the words to their sound is", () => {
  const p = new SpeechPlayer();
  const ctx = made.at(-1)!;
  p.enqueue(HALF_SECOND);
  ctx.currentTime = 8;
  p.textCame();
  ctx.currentTime = 8.97;
  p.enqueue(HALF_SECOND);
  expect(p.takeCounters()).toMatchObject({ gaps: 1, gap_ms: 1000 });
  p.close();
});
