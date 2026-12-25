import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { CueTimeline, type SpeechCues } from "./speech-cues.js";
import type { SpeechJob } from "./speech-job.js";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

function setup() {
  const log: string[] = [];
  let lose = (): void => {};
  const cues: SpeechCues = {
    take: (s) => {
      const mark = /<(\w+)>\s*/.exec(s);
      return mark ? { text: s.replace(mark[0], ""), reached: () => void log.push(mark[1]!) } : { text: s };
    },
    over: (cut) => void log.push(cut ? "cut" : "finished"),
    whenLost: (stop) => void (lose = stop),
  };
  const job: SpeechJob = { turnId: "t", cancelled: false, stream: undefined, queue: [], said: [], ended: false, wake: undefined };
  const timeline = new CueTimeline(cues, () => Date.now(), () => void log.push("hush"));
  const say = (...sentences: string[]): void => void job.said.push(...timeline.lift(job, sentences));
  return { log, job, timeline, say, now: Date.now(), lose: () => lose() };
}

test("a cue is reached when its sentence starts to play, not when it is made", () => {
  const { log, job, timeline, say, now } = setup();
  say("Hello.", "<a> First.");
  say("<b> Second.");
  expect(job.said).toEqual(["Hello.", "First.", "Second."]);
  timeline.starts(job, 0, now);
  timeline.starts(job, 1, now + 1000);
  timeline.starts(job, 2, now + 3000);
  timeline.ends(now + 5000);
  jest.advanceTimersByTime(999);
  expect(log).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(log).toEqual(["a"]);
  jest.advanceTimersByTime(2000);
  expect(log).toEqual(["a", "b"]);
  jest.advanceTimersByTime(2000);
  expect(log).toEqual(["a", "b", "finished"]);
});

test("a cue with no words of its own waits for the next sentence", () => {
  const { log, job, timeline, say, now } = setup();
  say("<a> .", "<b> Both.");
  expect(job.said).toEqual(["Both."]);
  timeline.starts(job, 0, now);
  jest.advanceTimersByTime(0);
  expect(log).toEqual(["a", "b"]);
});

test("the user cuts in: nothing planned is reached any more", () => {
  const { log, job, timeline, say, now } = setup();
  say("<a> First.", "<b> Second.");
  timeline.starts(job, 0, now);
  timeline.starts(job, 1, now + 1000);
  jest.advanceTimersByTime(500);
  timeline.cut();
  jest.advanceTimersByTime(5000);
  expect(log).toEqual(["a", "cut"]);
});

test("speech without cues is left alone", () => {
  const { log, job, timeline, say, now } = setup();
  say("Hello.");
  timeline.starts(job, 0, now);
  timeline.ends(now);
  timeline.cut();
  jest.advanceTimersByTime(1000);
  expect(log).toEqual([]);
});

test("when what is pointed at is gone, a reply that points stops, and one that does not point goes on", () => {
  const { log, job, timeline, say, now, lose } = setup();
  say("Hello.", "<a> First.");
  timeline.starts(job, 0, now);
  lose();
  expect(log).toEqual([]);
  timeline.starts(job, 1, now);
  jest.advanceTimersByTime(0);
  lose();
  expect(log).toEqual(["a", "hush"]);
});
