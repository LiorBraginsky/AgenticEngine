import { afterEach, beforeEach, expect, test } from "bun:test";
import { Work, WORK_IDLE_MS } from "./work.js";

let at: number;
let work: Work;
let heard: string[];

beforeEach(() => {
  [at, heard] = [1_000, []];
  work = new Work(() => at);
  work.onChange = (state) => heard.push(state);
  work.onPlace = (rect) => heard.push(rect === null ? "no place" : "place");
  work.onStop = () => heard.push(`stop, ${work.covers("t", "mac", "1") ? "still allowed" : "not allowed"}`);
  work.onEnd = (ids) => heard.push(`end ${ids.join()}, ${work.covers("t", "mac", "1") ? "still allowed" : "not allowed"}`);
});
afterEach(() => work.end());

const PLACE = { x: 0, y: 0, w: 1, h: 1 };

test("a permission is for one thread, one connector and one of its lives, and its time starts again with each use", async () => {
  work.allow("t", "mac", "1");
  expect([work.covers("t", "mac", "1"), work.covers("u", "mac", "1"), work.covers("t", "mail", "1"), work.covers("t", "mac", "2"), work.covers(undefined, "mac", "1")]).toStrictEqual([true, false, false, false, false]);
  at += WORK_IDLE_MS - 1;
  await work.during("t", "mac", async () => (at += 100_000));
  at += WORK_IDLE_MS - 1;
  expect([work.covers("t", "mac", "1"), work.active]).toStrictEqual([true, true]);
  at += 1;
  expect([work.covers("t", "mac", "1"), work.active]).toStrictEqual([false, false]);
  await work.during("t", "mac", async () => undefined);
  expect(work.covers("t", "mac", "1")).toBe(false);
});

test("a permission that came without a card is told from one that was given on a card", () => {
  work.allow("t", "mac", "1", true);
  expect([work.covers("t", "mac", "1"), work.allowedOnACard("t", "mac", "1")]).toStrictEqual([true, false]);
  work.allow("t", "mac", "1");
  expect([work.allowedOnACard("t", "mac", "1"), work.allowedOnACard(undefined, "mac", "1")]).toStrictEqual([true, false]);
});

test("the light goes out at Stop, not when the call under way has ended, and the next work lights it again", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const late = work.during("t", "mac", () => promise);
  work.end();
  expect([heard.at(-1), work.active]).toStrictEqual(["off", false]);
  work.allow("t", "mac", "1");
  expect(heard.at(-1)).toBe("on");
  resolve();
  await late;
  await work.during("t", "mac", async () => expect(heard.at(-1)).toBe("acting"));
});

test("new work lights up although a call of another connector from before the stop is still open", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const open = work.during("t", "mail", () => promise);
  work.end("mac");
  expect([heard.at(-1), work.active]).toStrictEqual(["off", false]);
  await work.during("t", "mac", async () => {
    work.worksAt(PLACE);
    expect([heard.slice(-2), work.active]).toStrictEqual([["acting", "place"], true]);
  });
  expect(heard.at(-1)).toBe("off");
  resolve();
  await open;
});

test("the end of one connector's work leaves the permission and the calls of another", async () => {
  work.allow("t", "mac", "1");
  work.allow("t", "mail", "1");
  await work.during("t", "mail", async () => work.end("mac"));
  expect([work.covers("t", "mac", "1"), work.covers("t", "mail", "1")]).toStrictEqual([false, true]);
  expect(heard.filter((h) => h.startsWith("end"))).toStrictEqual(["end mac, not allowed"]);
});

test("Stop takes the place away, closes the cards, then ends the permission and tells who worked", async () => {
  work.allow("t", "mac", "1");
  await work.during("t", "mac", async () => {
    work.worksAt(PLACE);
    work.end();
    work.worksAt(PLACE);
    await work.during("t", "mac", async () => work.worksAt(PLACE));
  });
  expect(heard).toStrictEqual(["on", "acting", "place", "no place", "stop, still allowed", "end mac, not allowed", "off"]);
  heard = [];
  await work.during("t", "mac", async () => work.worksAt(PLACE));
  expect(heard).toStrictEqual(["acting", "place", "off"]);
});
