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
    // thinking keeps the live line until the final words arrive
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
