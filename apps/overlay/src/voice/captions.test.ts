import { describe, expect, test } from "bun:test";
import { EMPTY_CAPTIONS, MAX_CAPTION_LINES, reduceCaptions, type Captions } from "./captions.js";

type Ev = Parameters<typeof reduceCaptions>[1];
const run = (evs: Ev[], from: Captions = EMPTY_CAPTIONS) => evs.reduce(reduceCaptions, from);
const view = (c: Captions) => c.lines.map((l) => `${l.kind}${l.live ? "*" : ""}:${l.text}`);

describe("voice pill captions", () => {
  test("partials replace the live user line; user_turn makes it final", () => {
    const c = run([
      { type: "partial", text: "what's on" },
      { type: "partial", text: "what's on my plate" },
      { type: "user", text: "What's on my plate this afternoon?" },
    ]);
    expect(view(c)).toEqual(["user:What's on my plate this afternoon?"]);
  });

  test("a dropped utterance (back to listening, no user_turn) removes its live line", () => {
    const c = run([{ type: "user", text: "first" }, { type: "partial", text: "uh" }, { type: "state", state: "listening" }]);
    expect(view(c)).toEqual(["user:first"]);
    expect(view(run([{ type: "partial", text: "hi" }, { type: "state", state: "thinking" }]))).toEqual(["user*:hi"]);
  });

  test("a final turn without partials is still shown", () => {
    expect(view(run([{ type: "user", text: "hello" }]))).toEqual(["user:hello"]);
  });

  test("thinking shows the activity, which then turns into the first spoken sentence", () => {
    const c = run([
      { type: "user", text: "plans?" },
      { type: "activity", text: "Using Calendar…" },
      { type: "activity", text: "Searching memory…" },
    ]);
    expect(view(c)).toEqual(["user:plans?", "activity:Searching memory…"]);
    const d = run([{ type: "engine", text: "Two things." }, { type: "engine", text: "And a PR." }], c);
    expect(view(d)).toEqual(["user:plans?", "engine:Two things.", "engine:And a PR."]);
  });

  test("a retracted turn re-opens its line for the merged turn's words", () => {
    const c = run([
      { type: "user", text: "Okay and" },
      { type: "activity", text: "Working…" },
      { type: "retract" },
      { type: "partial", text: "Okay and one more thing" },
    ]);
    expect(view(c)).toEqual(["user*:Okay and one more thing"]);
  });

  test(`keeps at most ${MAX_CAPTION_LINES} lines, oldest out first; idle and reset clear`, () => {
    const many = run(Array.from({ length: 7 }, (_, i) => ({ type: "engine" as const, text: `s${i}` })));
    expect(view(many)).toEqual(["engine:s3", "engine:s4", "engine:s5", "engine:s6"]);
    expect(run([{ type: "state", state: "idle" }], many).lines).toEqual([]);
    expect(run([{ type: "reset" }], many).lines).toEqual([]);
  });

  test("line ids stay stable when a line is replaced, so the view can keep its node", () => {
    const a = run([{ type: "partial", text: "a" }]);
    const b = run([{ type: "partial", text: "ab" }], a);
    expect(b.lines[0]!.id).toBe(a.lines[0]!.id);
  });
});

test("a blip while the Engine speaks (back to speaking, no user_turn) removes its live line", () => {
  const c = run([
    { type: "engine", text: "Two things." },
    { type: "state", state: "hearing" },
    { type: "partial", text: "uh" },
    { type: "state", state: "speaking" },
  ]);
  expect(view(c)).toEqual(["engine:Two things."]);
});

describe("a phrase that was not said to Engine", () => {
  const talk: Ev[] = [{ type: "user", text: "Plans?" }, { type: "engine", text: "Two things." }];
  const skip = (turnId: string, text: string): Ev => ({ type: "skipped", turnId, text });
  const seen = (c: Captions) => [...view(c), ...(c.skipped ? [`skipped:${c.skipped.text}`] : [])];

  test("takes the place of the words being heard, then of the phrase skipped before it; the conversation stays", () => {
    const one = run([...talk, { type: "partial", text: "They had been" }, skip("t1", "They had been waiting.")]);
    expect(seen(one)).toEqual(["user:Plans?", "engine:Two things.", "skipped:They had been waiting."]);
    const two = run([skip("t2", "Since morning.")], one);
    expect(seen(two)).toEqual(["user:Plans?", "engine:Two things.", "skipped:Since morning."]);
    expect(two.skipped?.turnId).toBe("t2");
  });

  test("pushes no line of a full conversation out", () => {
    const full = run(Array.from({ length: MAX_CAPTION_LINES }, (_, i) => ({ type: "engine" as const, text: `s${i}` })));
    expect(run([skip("t1", "Alone?"), { type: "skip_over" }], full).lines).toEqual(full.lines);
  });

  test("stays while the voice only changes its state between talking ones", () => {
    const states = (["listening", "hearing", "thinking", "speaking"] as const).map((state) => ({ type: "state" as const, state }));
    expect(seen(run([skip("t1", "Alone?"), ...states]))).toEqual(["skipped:Alone?"]);
  });

  const leaves: [string, Ev, string[]][] = [
    ["its time is over", { type: "skip_over" }, []],
    ["the user starts to speak", { type: "partial", text: "And" }, ["user*:And"]],
    ["the user said something", { type: "user", text: "And today?" }, ["user:And today?"]],
    ["Engine speaks", { type: "engine", text: "One more." }, ["engine:One more."]],
    ["Engine works", { type: "activity", text: "Using Calendar…" }, ["activity:Using Calendar…"]],
    ["the microphone is muted", { type: "state", state: "muted" }, []],
    ["the voice fails", { type: "state", state: "error" }, []],
    ["the voice stops", { type: "state", state: "idle" }, []],
    ["a new talk begins", { type: "reset" }, []],
  ];
  for (const [when, ev, left] of leaves) {
    test(`leaves when ${when}`, () => expect(seen(run([skip("t1", "Alone?"), ev]))).toEqual(left));
  }
});
