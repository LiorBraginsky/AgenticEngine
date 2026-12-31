import { test, expect, describe } from "bun:test";
import {
  BUSY_AFTER_MS,
  formatElapsed,
  initialPresence,
  presenceStripVisible,
  presenceView,
  reducePresence,
  type PresenceEvent,
  type PresenceModel,
} from "./state.js";

function run(events: Array<[PresenceEvent["type"], number]>, start = 0): PresenceModel {
  let m = initialPresence(start);
  for (const [type, at] of events) m = reducePresence(m, { type } as PresenceEvent, at);
  return m;
}

describe("presence state machine", () => {
  test("starts idle with an empty label", () => {
    const v = presenceView(initialPresence(0), 0);
    expect(v.state).toBe("idle");
    expect(v.label).toBe("");
  });

  test("request → thinking, then content → idle", () => {
    const thinking = run([["request-sent", 10]]);
    expect(presenceView(thinking, 20).state).toBe("thinking");
    expect(presenceView(thinking, 20).label).toBe("Thinking…");
    const done = reducePresence(thinking, { type: "content-shown" }, 30);
    expect(presenceView(done, 30).state).toBe("idle");
  });

  test("long thinking becomes working (busy) with an elapsed clock, never an error", () => {
    const m = run([["request-sent", 1_000]]);
    expect(presenceView(m, 1_000 + BUSY_AFTER_MS - 1).state).toBe("thinking");
    const v = presenceView(m, 1_000 + 42_000);
    expect(v.state).toBe("working");
    expect(v.label).toBe("Still working · 0:42");
    expect(v.label.toLowerCase()).not.toContain("error");
  });

  test("a new request restarts the busy clock", () => {
    const m = run([["request-sent", 0], ["request-sent", 50_000]]);
    expect(presenceView(m, 51_000).state).toBe("thinking");
  });

  test("listen-start → listening; listen-stop without request → idle", () => {
    const m = run([["listen-start", 1]]);
    expect(presenceView(m, 2).label).toBe("Listening…");
    expect(reducePresence(m, { type: "listen-stop" }, 3).state).toBe("idle");
  });

  test("listen-stop after request keeps thinking", () => {
    const m = run([["listen-start", 1], ["request-sent", 2], ["listen-stop", 3]]);
    expect(m.state).toBe("thinking");
  });

  test("speak-start → speaking, speak-end → idle; content-shown does not cut speech", () => {
    const m = run([["request-sent", 1], ["speak-start", 2], ["content-shown", 3]]);
    expect(m.state).toBe("speaking");
    expect(reducePresence(m, { type: "speak-end" }, 4).state).toBe("idle");
  });

  test("attention only from idle; settled always returns to idle", () => {
    expect(run([["attention", 1]]).state).toBe("attention");
    expect(run([["request-sent", 1], ["attention", 2]]).state).toBe("thinking");
    expect(run([["request-sent", 1], ["settled", 2]]).state).toBe("idle");
  });

  test("an event that does not change the state keeps the original since", () => {
    const m = run([["listen-start", 5], ["listen-start", 9]]);
    expect(m.since).toBe(5);
  });
});

test("formatElapsed renders m:ss", () => {
  expect(formatElapsed(0)).toBe("0:00");
  expect(formatElapsed(9_999)).toBe("0:09");
  expect(formatElapsed(125_000)).toBe("2:05");
  expect(formatElapsed(-5)).toBe("0:00");
});

describe("presence strip visibility", () => {
  const idle = { state: "idle", label: "", elapsedMs: 0 } as const;
  const thinking = { state: "thinking", label: "Thinking…", elapsedMs: 0 } as const;
  const speaking = { state: "speaking", label: "", elapsedMs: 0 } as const;
  const listening = { state: "listening", label: "Listening…", elapsedMs: 0 } as const;
  const attention = { state: "attention", label: "I have something for you", elapsedMs: 0 } as const;
  test("only the wait for an answer shows it, never a window that is already open", () => {
    expect(presenceStripVisible(thinking, true)).toBe(true);
    for (const view of [idle, thinking, speaking, listening, attention]) expect(presenceStripVisible(view, false)).toBe(false);
  });
  test("a state without words leaves no empty pill", () => {
    expect(presenceStripVisible(idle, true)).toBe(false);
    expect(presenceStripVisible(speaking, true)).toBe(false);
  });
});

test("content-shown after a reply-less turn ends thinking but never cuts speech", () => {
  expect(run([["request-sent", 1], ["content-shown", 2]]).state).toBe("idle");
  expect(run([["speak-start", 1], ["content-shown", 2]]).state).toBe("speaking");
});
