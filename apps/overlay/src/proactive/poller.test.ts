import { expect, test } from "bun:test";
import type { OutboxItem } from "./api.js";
import { canShowCard, LASTING_MS, MAX_WAIT_MS, POLL_MS, ProactivePoller, type CardStage } from "./poller.js";

async function until(cond: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((r) => setTimeout(r, 1));
  }
}

const item = (seq: number, kind: OutboxItem["trigger"]["kind"] = "reminder"): OutboxItem => ({
  id: `11111111-1111-4111-8111-${String(seq).padStart(12, "0")}`,
  seq,
  createdAt: "2026-12-10T12:00:00.000Z",
  text: `item ${seq}`,
  trigger: { kind, label: "r" },
  state: "card",
  canSay: false,
  why: "w",
});

function setup(replies: { epoch: string; items: OutboxItem[] }[]) {
  const urls: string[] = [];
  const auths: (string | null)[] = [];
  let free = true;
  let now = 0;
  const shown: number[] = [];
  const waiting: number[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const poller = new ProactivePoller({
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "tok",
      fetchFn: async (u, init) => {
        urls.push(u);
        auths.push(new Headers(init?.headers).get("authorization"));
        return Response.json(replies.shift() ?? { epoch: "e1", items: [] });
      },
    },
    canShow: () => free,
    show: (i) => shown.push(i.seq),
    waiting: (count) => waiting.push(count),
    now: () => now,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  return { poller, urls, auths, shown, waiting, timers, setFree: (v: boolean) => { free = v; }, setNow: (v: number) => { now = v; } };
}

test("follows the cursor, sends the token only as a header, re-arms every POLL_MS", async () => {
  const t = setup([{ epoch: "e1", items: [item(1), item(2)] }, { epoch: "e1", items: [item(3)] }]);
  await t.poller.tick();
  expect(t.urls[0]).toBe("http://127.0.0.1:7777/proactive?after=0");
  expect(t.urls[0]).not.toContain("tok");
  expect(t.auths[0]).toBe("Bearer tok");
  expect(t.shown).toEqual([1]);
  t.poller.drain();
  expect(t.shown).toEqual([1, 2]);
  await t.poller.tick();
  expect(t.urls[1]).toBe("http://127.0.0.1:7777/proactive?after=2&epoch=e1");
  expect(t.shown).toEqual([1, 2, 3]);
  t.poller.start();
  await until(() => t.timers.length > 0, "the next poll to be armed");
  expect(t.timers.at(-1)?.ms).toBe(POLL_MS);
  t.poller.stop();
});

const CREATED = Date.parse(item(0).createdAt);
for (const [kind, limit] of [["handoff", MAX_WAIT_MS], ["task", MAX_WAIT_MS], ["reminder", LASTING_MS], ["ritual", LASTING_MS]] as const) {
  test(`waits while a turn is on screen; a ${kind} card is dropped after ${limit / 60_000} minutes, not before`, async () => {
    for (const [waited, shown] of [[limit, [1]], [limit + 1, []]] as const) {
      const t = setup([{ epoch: "e1", items: [item(1, kind)] }]);
      t.setNow(CREATED);
      t.setFree(false);
      await t.poller.tick();
      expect(t.shown).toEqual([]);
      t.setNow(CREATED + waited);
      t.setFree(true);
      t.poller.drain();
      expect(t.shown).toEqual([...shown]);
    }
  });
}

test("a waiting card the daemon no longer has is not shown", async () => {
  const t = setup([{ epoch: "e1", items: [item(1), item(2)] }, { epoch: "e1", items: [item(2)] }]);
  t.setFree(false);
  await t.poller.tick();
  await t.poller.tick();
  expect(t.urls[1]).toBe("http://127.0.0.1:7777/proactive?after=0&epoch=e1");
  t.setFree(true);
  t.poller.drain();
  t.poller.drain();
  expect(t.shown).toEqual([2]);
});

test("a reminder waits behind as many cards as the daemon keeps", async () => {
  const items = Array.from({ length: 20 }, (_, i) => item(i + 1));
  const t = setup([{ epoch: "e1", items }]);
  t.setFree(false);
  await t.poller.tick();
  t.setFree(true);
  items.forEach(() => t.poller.drain());
  expect(t.shown).toEqual(items.map((i) => i.seq));
});

test("a restarted daemon (new epoch) resets the cursor; odd replies are ignored", async () => {
  const t = setup([{ epoch: "e1", items: [item(5)] }, { epoch: "e2", items: [item(1)] }, { epoch: "e2", items: [{ ...item(2), id: "not-a-uuid" }] }]);
  await t.poller.tick();
  await t.poller.tick();
  expect(t.shown).toEqual([5, 1]);
  await t.poller.tick();
  expect(t.shown).toEqual([5, 1]);
});

test("requeue: a card the window could not take comes back first on the next drain", async () => {
  const t = setup([{ epoch: "e1", items: [item(1), item(2)] }]);
  await t.poller.tick();
  expect(t.shown).toEqual([1]);
  t.poller.requeue(item(1));
  t.poller.drain();
  expect(t.shown).toEqual([1, 1]);
  t.poller.drain();
  expect(t.shown).toEqual([1, 1, 2]);
});

test("requeue while the outbox is being asked: the card is not lost", async () => {
  const t = setup([{ epoch: "e1", items: [item(1)] }]);
  await t.poller.tick();
  t.setFree(false);
  const asking = t.poller.tick();
  t.poller.requeue(item(1));
  await asking;
  t.setFree(true);
  t.poller.drain();
  expect(t.shown).toEqual([1, 1]);
});

test("requeue keeps the first arrival time: a card that keeps failing still expires", async () => {
  const t = setup([{ epoch: "e1", items: [item(1, "handoff")] }]);
  await t.poller.tick();
  expect(t.shown).toEqual([1]);
  t.setNow(MAX_WAIT_MS - 1);
  t.poller.requeue(item(1, "handoff"));
  t.poller.drain();
  expect(t.shown).toEqual([1, 1]);
  t.setNow(MAX_WAIT_MS + 1);
  t.poller.requeue(item(1, "handoff"));
  t.poller.drain();
  expect(t.shown).toEqual([1, 1]);
});

test("requeue ignores an item of an older epoch (the daemon restarted)", async () => {
  const t = setup([{ epoch: "e1", items: [item(1)] }, { epoch: "e2", items: [] }]);
  await t.poller.tick();
  t.setFree(false);
  await t.poller.tick();
  t.poller.requeue(item(1));
  t.setFree(true);
  t.poller.drain();
  expect(t.shown).toEqual([1]);
});

const FREE: CardStage = { turnRunning: false, paletteOpen: false, cardShown: false, widgetHasContent: false, widgetVisible: false };
const stages: [string, Partial<CardStage>, boolean][] = [
  ["nothing is on screen", {}, true],
  ["a turn is running", { turnRunning: true }, false],
  ["the palette is open", { paletteOpen: true }, false],
  ["another card is up", { cardShown: true }, false],
  ["the widget window shows an answer", { widgetHasContent: true, widgetVisible: true }, false],
  ["the widget window was hidden with its answer", { widgetHasContent: true }, true],
  ["the widget window is up but empty", { widgetVisible: true }, true],
];
for (const [when, stage, can] of stages) {
  test(`a card ${can ? "may" : "may not"} show when ${when}`, () => {
    expect(canShowCard({ ...FREE, ...stage })).toBe(can);
  });
}

test("a task's words said aloud reach the conversation and bring no card", async () => {
  const told: OutboxItem = { ...item(1), trigger: { kind: "task", label: "Background tasks" }, state: "spoken" };
  const arrived: number[] = [];
  const shown: number[] = [];
  const poller = new ProactivePoller({
    api: { baseUrl: "http://127.0.0.1:7777", token: "tok", fetchFn: async () => Response.json({ epoch: "e1", items: [told] }) },
    canShow: () => true,
    show: (i) => shown.push(i.seq),
    arrived: (i) => arrived.push(i.seq),
  });
  await poller.tick();
  expect([arrived, shown]).toEqual([[1], []]);
});

test("says how many cards wait behind the one on screen, also when one arrives later or is taken back", async () => {
  const t = setup([{ epoch: "e1", items: [item(1), item(2)] }, { epoch: "e1", items: [item(2), item(3)] }, { epoch: "e1", items: [item(3)] }]);
  await t.poller.tick();
  t.setFree(false);
  await t.poller.tick();
  await t.poller.tick();
  expect([t.shown, t.waiting]).toEqual([[1], [1, 2, 1]]);
  t.setFree(true);
  t.poller.drain();
  expect([t.shown, t.waiting.at(-1)]).toEqual([[1, 3], 0]);
});
