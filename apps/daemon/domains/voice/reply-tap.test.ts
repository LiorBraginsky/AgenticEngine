import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { ReplyTap, type ReplyTextEvent } from "./reply-tap.js";

const taps: ReplyTap[] = [];
afterEach(() => {
  for (const t of taps.splice(0)) t.clear();
});
function tap(opts?: ConstructorParameters<typeof ReplyTap>[0]): ReplyTap {
  const t = new ReplyTap(opts);
  taps.push(t);
  return t;
}

describe("ReplyTap", () => {
  test("text published before the subscriber arrives is replayed, then streamed live", () => {
    const t = tap();
    t.publish("a", { type: "delta", text: "Hi. " });
    const got: ReplyTextEvent[] = [];
    t.subscribe("a", (ev) => got.push(ev));
    t.publish("a", { type: "delta", text: "More." });
    t.publish("a", { type: "done" });
    expect(got).toEqual([
      { type: "delta", text: "Hi. " },
      { type: "delta", text: "More." },
      { type: "done" },
    ]);
    expect(t.size).toBe(0); // done frees the entry
  });

  test("a reply that finished before anyone subscribed is replayed whole, then freed", () => {
    const t = tap();
    t.publish("a", { type: "delta", text: "Done already." });
    t.publish("a", { type: "done" });
    const got: ReplyTextEvent[] = [];
    t.subscribe("a", (ev) => got.push(ev));
    expect(got.map((e) => e.type)).toEqual(["delta", "done"]);
    expect(t.size).toBe(0);
  });

  test("unsubscribing drops the entry; later text is buffered again only under a new entry", () => {
    const t = tap();
    const got: ReplyTextEvent[] = [];
    const off = t.subscribe("a", (ev) => got.push(ev));
    off();
    expect(t.size).toBe(0);
    t.publish("a", { type: "delta", text: "late" });
    expect(got).toEqual([]);
  });

  test("bounded: the oldest reply is evicted and unclaimed text stops at the char cap", () => {
    const t = tap({ maxEntries: 2, maxBufferedChars: 5 });
    t.publish("a", { type: "delta", text: "1" });
    t.publish("b", { type: "delta", text: "12345" });
    t.publish("b", { type: "delta", text: "6" }); // over the cap: dropped
    t.publish("c", { type: "delta", text: "1" });
    expect(t.size).toBe(2);
    const b: ReplyTextEvent[] = [];
    t.subscribe("b", (ev) => b.push(ev));
    expect(b).toEqual([{ type: "delta", text: "12345" }]);
    const a: ReplyTextEvent[] = [];
    t.subscribe("a", (ev) => a.push(ev)); // evicted earlier: nothing to replay
    expect(a).toEqual([]);
  });

  test("a listener that throws does not reach the publisher, and the reply text it quotes is not logged", () => {
    const t = tap();
    t.subscribe("a", (ev) => {
      throw new Error(`cannot say ${JSON.stringify(ev)}`);
    });
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() => t.publish("a", { type: "delta", text: "private words" })).not.toThrow();
      expect(logged).toHaveBeenCalledTimes(1);
      expect(Bun.inspect(logged.mock.calls)).not.toContain("private words");
    } finally {
      logged.mockRestore();
    }
  });

  test("a reply nobody claims is dropped after keepMs, finished or not", () => {
    jest.useFakeTimers();
    try {
      const t = tap({ keepMs: 1000 });
      t.publish("open", { type: "delta", text: "Hi." });
      t.publish("finished", { type: "delta", text: "Hi." });
      t.publish("finished", { type: "done" });
      jest.advanceTimersByTime(999);
      expect(t.size).toBe(2);
      jest.advanceTimersByTime(1);
      expect(t.size).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("an old subscriber's unsubscribe does not cut off the newer one", () => {
    const t = tap();
    const got: ReplyTextEvent[] = [];
    const unsubOld = t.subscribe("a", () => {});
    t.subscribe("a", (ev) => got.push(ev));
    unsubOld();
    t.publish("a", { type: "delta", text: "Hi." });
    expect(got).toEqual([{ type: "delta", text: "Hi." }]);
  });

  test("a subscribed reply outlives keepMs (long tool rounds keep streaming)", async () => {
    const t = tap({ keepMs: 0 });
    const got: ReplyTextEvent[] = [];
    t.subscribe("a", (ev) => got.push(ev));
    // Timers fire in order: an expiry armed at 0 ms would run before this one.
    await new Promise((r) => setTimeout(r, 1));
    t.publish("a", { type: "delta", text: "Late." });
    expect(got).toEqual([{ type: "delta", text: "Late." }]);
  });

  test("done for an id nobody published to creates nothing", () => {
    const t = tap();
    t.publish("x", { type: "done" });
    expect(t.size).toBe(0);
  });
});
