import { expect, spyOn, test } from "bun:test";
import { KnownVoice, type VoicePrint } from "./known-voice.js";

const at = (degrees: number): VoicePrint => {
  const r = (degrees * Math.PI) / 180;
  return Float32Array.from([Math.cos(r), Math.sin(r)]);
};
const USER = [at(0), at(20)];
const USER_AGAIN = [at(10)];
const TV = [at(170), at(180)];

function readyFor(...phrases: VoicePrint[][]): KnownVoice {
  const known = new KnownVoice();
  for (const phrase of phrases) known.judged(phrase, "engine");
  expect(known.state).toBe("ready");
  return known;
}

test("two phrases of one voice said to Engine make the sample, until then every voice is unsure", () => {
  const known = new KnownVoice();
  expect([known.state, known.whose(TV)]).toEqual(["empty", "unsure"]);
  known.judged(USER, "engine");
  expect([known.state, known.whose(TV)]).toEqual(["heard", "unsure"]);
  known.judged(USER_AGAIN, "engine");
  expect([known.state, known.whose(USER), known.whose(TV)]).toEqual(["ready", "own", "other"]);
});

test("phrases not said to Engine, or not judged, teach nothing", () => {
  const known = new KnownVoice();
  known.judged(USER, "others");
  known.judged(USER, "unsure");
  known.judged(USER);
  expect(known.state).toBe("empty");
});

test("a phrase with two voices in it, or without prints, teaches nothing", () => {
  const known = new KnownVoice();
  const mixed = [...USER, ...TV];
  expect([known.canTeach(mixed), known.canTeach([]), known.canTeach(USER)]).toEqual([false, false, true]);
  known.judged(mixed, "engine");
  known.judged([], "engine");
  expect(known.state).toBe("empty");
});

test("two unlike voices do not make a sample, the later one waits for its pair", () => {
  const known = new KnownVoice();
  known.judged(TV, "engine");
  known.judged(USER, "engine");
  expect(known.state).toBe("heard");
  known.judged(USER_AGAIN, "engine");
  expect([known.whose(USER), known.whose(TV)]).toEqual(["own", "other"]);
});

test("the user's voice in one window of a long stranger's phrase makes the phrase own", () => {
  const known = readyFor(USER, USER_AGAIN);
  expect(known.whose([...TV, ...TV, ...TV, at(5), ...TV])).toBe("own");
});

test("the bar lies at a likeness of 0.30 with the middle of the sample", () => {
  const known = readyFor([at(0)], [at(0)]);
  const like = (x: number): VoicePrint => Float32Array.from([x, Math.sqrt(1 - x * x)]);
  expect([known.whose([like(0.31)]), known.whose([like(0.29)])]).toEqual(["own", "other"]);
});

test("a phrase too short for a print stays unsure with a sample too", () => {
  expect(readyFor(USER, USER_AGAIN).whose([])).toBe("unsure");
});

test("a ready sample asks for no more lessons and does not drift", () => {
  const known = readyFor([at(0)], [at(0)]);
  expect(known.canTeach([at(0)])).toBe(false);
  for (let i = 0; i < 20; i++) known.judged([at(70)], "engine");
  expect([known.whose([at(70)]), known.whose([at(100)])]).toEqual(["own", "other"]);
});

test("two phrases of another voice in a row said to Engine drop the sample and are not learned", () => {
  const known = readyFor(USER, USER_AGAIN);
  known.judged(TV, "engine");
  expect(known.state).toBe("ready");
  known.judged(TV, "engine");
  expect([known.state, known.whose(TV)]).toEqual(["empty", "unsure"]);
});

test("the user's own phrase between them keeps the sample, doubtful phrases change nothing", () => {
  const known = readyFor(USER, USER_AGAIN);
  known.judged(TV, "engine");
  known.judged(USER);
  known.judged(TV, "engine");
  expect(known.state).toBe("ready");
  known.judged(TV, "unsure");
  known.judged([], "engine");
  expect(known.state).toBe("ready");
  known.judged(TV, "engine");
  expect(known.state).toBe("empty");
});

test("a phrase of another voice said to others between them keeps the sample: they are not in a row", () => {
  const known = readyFor(USER, USER_AGAIN);
  for (const verdict of ["engine", "others", "engine"] as const) known.judged(TV, verdict);
  expect(known.state).toBe("ready");
  known.judged(TV, "engine");
  expect(known.state).toBe("empty");
});

test("forget drops a ready sample and a half-learned one", () => {
  const known = readyFor(USER, USER_AGAIN);
  known.forget();
  expect([known.state, known.whose(TV)]).toEqual(["empty", "unsure"]);
  known.judged(USER, "engine");
  known.forget();
  known.judged(USER_AGAIN, "engine");
  expect(known.state).toBe("heard");
});

test("nothing about a voice reaches a log or the serialized object", () => {
  const out = [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")];
  try {
    const known = readyFor(USER, USER_AGAIN);
    known.whose(TV);
    expect(JSON.stringify(known)).toBe("{}");
    expect(out.flatMap((s) => s.mock.calls)).toEqual([]);
  } finally {
    for (const s of out) s.mockRestore();
  }
});
