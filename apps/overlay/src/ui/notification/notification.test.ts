import { expect, test } from "bun:test";
import { notification, NOTIFICATION_MS } from "../index.js";

test("one line of plain text that leaves by itself and waits while the pointer is on it", () => {
  const waiting = new Map<number, { run: () => void; ms: number }>();
  let n = 0;
  let left = 0;
  const line = notification("<b>Polish</b> added", {
    onLeave: () => { left++; },
    timers: { set: (run, ms) => { waiting.set(++n, { run, ms }); return n; }, clear: (t) => { waiting.delete(t as number); } },
  });
  const waits = (): number[] => [...waiting.values()].map((t) => t.ms);
  expect(line.textContent).toBe("<b>Polish</b> added");
  expect(waits()).toEqual([NOTIFICATION_MS]);
  line.dispatchEvent(new window.Event("mouseenter") as unknown as Event);
  expect(waits()).toEqual([]);
  line.dispatchEvent(new window.Event("mouseleave") as unknown as Event);
  expect(waits()).toEqual([NOTIFICATION_MS]);
  for (const t of waiting.values()) t.run();
  expect(left).toBe(1);
});
