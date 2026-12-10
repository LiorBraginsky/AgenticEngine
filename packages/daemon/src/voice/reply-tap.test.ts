import { afterEach, describe, expect, test } from "bun:test";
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

  test("done for an id nobody published to creates nothing", () => {
    const t = tap();
    t.publish("x", { type: "done" });
    expect(t.size).toBe(0);
  });
});
