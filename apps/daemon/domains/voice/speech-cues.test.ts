import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { CueTimeline, type SpeechCues } from "./speech-cues.js";
import type { SpeechJob } from "./speech-job.js";
import { ScreenSeen } from "@agentic/contracts";
import type { ModelClient } from "../models/index.js";
import type { EngineToolTurn } from "../providers/index.js";
import { createScreen } from "../screen/index.js";
import { notYetSaid, SentenceStream, speakableSentences } from "./text.js";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

function setup() {
  const log: string[] = [];
  let lose = (): void => {};
  const cues: SpeechCues = {
    settle: (raw) => raw,
    take: (s) => {
      const mark = /<(\w+)>\s*/.exec(s);
      return mark ? { text: s.replace(mark[0], ""), reached: () => void log.push(mark[1]!) } : { text: s };
    },
    over: (cut) => void log.push(cut ? "cut" : "finished"),
    whenLost: (stop) => void (lose = stop),
  };
  const job: SpeechJob = { turnId: "t", cancelled: false, stream: undefined, queue: [], said: [], tails: new Set(), ended: false, wake: undefined };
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

const node = (n: number) => ({ n, parent: n === 1 ? null : 1, role: "AXButton", label: `part ${n}`, value: "", rect: { x: 0, y: 0, w: 90, h: 90 }, marks: [] });
const SEEN = ScreenSeen.parse({ id: 1, ok: true, window: { app: "Mail", title: "Letter", rect: { x: 0, y: 0, w: 900, h: 900 } }, nodes: [1, 12, 13].map(node), partial: false, blind: false });

async function speak(raw: string, step: number) {
  const framed: unknown[] = [];
  const eyes = { look: async () => ({ ok: true as const, seen: SEEN }), frame: async (_: number, blocks: unknown) => framed.push(blocks), workFrame: async () => undefined, clear: async () => {}, glow: async () => {}, paint: async () => {}, rest: () => undefined, stop: () => {} };
  const screen = createScreen({ helper: undefined, appPid: null, spoken: () => true, eyes })!;
  const turn: EngineToolTurn = { model: {} as ModelClient, untrustedSeen: false, used: new Set(), said: "what is this?", clientSessionId: "c" };
  await screen.tools.call("screen_look", {}, turn);
  const job: SpeechJob = { turnId: "t", cancelled: false, stream: undefined, queue: [], said: [], tails: new Set(), ended: false, wake: undefined };
  const timeline = new CueTimeline(screen.cues, () => Date.now(), () => {});
  const stream = new SentenceStream(undefined, undefined, (raw) => timeline.settle(raw, "c"));
  const say = (sentences: string[]) => void job.said.push(...timeline.lift(job, sentences));
  for (let at = 0; at < raw.length; at += step) say(stream.push(raw.slice(at, at + step)));
  say(stream.endRound());
  const text = screen.tools.finishReply!(raw, turn);
  const again = notYetSaid(job.said, speakableSentences(text));
  for (const reached of job.cues?.values() ?? []) reached();
  screen.stop();
  return { said: job.said, text, again, framed };
}

test("what is spoken, shown and framed is the same however a mark is written and wherever the stream cuts it", async () => {
  const marks = ["{s12}", "⟦s12⟩", "[s12]", "<s12>", "{s12}:", "{s12} –", "{s12},", "s12", "s12.", "{S12}", "{s12.}", "**{s12}**", "`{s12}`"];
  for (const mark of marks) {
    for (const step of [1, 2, 3, 50]) {
      const heard = await speak(`This is mail. ${mark} Here you send. Then wait.`, step);
      expect({ mark, step, ...heard }).toEqual({ mark, step, said: ["This is mail.", "Here you send.", "Then wait."], text: "This is mail. Here you send. Then wait.", again: [], framed: [[[12]]] });
    }
  }
  expect(await speak("Press Send {s12}. Look here.{s13} Then wait.", 2)).toEqual({ said: ["Press Send.", "Look here.", "Then wait."], text: "Press Send. Look here. Then wait.", again: [], framed: [[[12]], [[13]]] });
  expect(await speak("The total is here. {s1,s12}: Two parts. {s13}, {s1} both.", 3)).toEqual({ said: ["The total is here.", "Two parts.", "both."], text: "The total is here. Two parts. both.", again: [], framed: [[[1, 12]], [[13], [1]]] });
});
