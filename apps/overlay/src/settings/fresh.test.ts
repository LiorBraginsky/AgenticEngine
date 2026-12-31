import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { FRESH_MS, keepFresh } from "./fresh.js";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

function watched() {
  const st = { up: true, theirs: "a", mine: "a", connected: true, missed: false, busy: false, said: [] as string[], saves: true, reads: 0, loads: 0, asks: 0, answers: [] as (() => void)[], waits: false };
  const reply = (): Response => !st.up ? new Response("", { status: 503 }) : new Response(JSON.stringify({ revision: st.theirs, whoAnswers: null, voice: { enabled: true, stt: "s", tts: {} }, recentTurns: [] }));
  keepFresh({
    api: {
      baseUrl: "http://engine", token: "t",
      fetchFn: () => {
        st.asks += 1;
        return st.waits ? new Promise((r) => { st.answers.push(() => r(reply())); }) : Promise.resolve(reply());
      },
    },
    controller: { revision: () => st.mine, connected: () => st.connected },
    follow: () => {
      st.loads += 1;
      if (st.saves) { st.mine = st.theirs; st.connected = true; }
      return Promise.resolve(st.saves);
    },
    readPages: () => { st.reads += 1; },
    isBusy: () => st.busy,
    takeMissed: () => { const was = st.missed; st.missed = false; return was; },
    tell: (state) => { st.said.push(state); },
  });
  return st;
}
async function tick(): Promise<void> {
  jest.advanceTimersByTime(FRESH_MS);
  await settle();
}

test("the pages are read again after a change made elsewhere, once", async () => {
  const st = watched();
  await tick();
  expect([st.loads, st.reads]).toEqual([0, 0]);
  st.theirs = "b";
  await tick();
  await tick();
  expect([st.loads, st.reads, st.asks]).toEqual([1, 1, 3]);
});

test("a slow answer is not a missed one: nothing is read again; meanwhile nothing more is asked", async () => {
  const st = watched();
  st.waits = true;
  await tick();
  await tick();
  expect(st.asks).toBe(1);
  st.waits = false;
  st.answers[0]!();
  await settle();
  await tick();
  expect([st.loads, st.reads, st.asks]).toEqual([0, 0, 2]);
});

test("while the person is busy only the line at the bottom changes; when that ends the pages are read again, once", async () => {
  const st = watched();
  st.busy = true;
  st.up = false;
  await tick();
  st.up = true;
  st.theirs = "b";
  await tick();
  expect([st.loads, st.reads, st.said]).toEqual([0, 0, ["unreachable", "connected"]]);
  st.busy = false;
  await tick();
  await tick();
  expect([st.loads, st.reads]).toEqual([1, 1]);
});

test("while an unsaved change keeps the page from taking the newer settings, the other panels are not read over and over", async () => {
  const st = watched();
  st.saves = false;
  st.theirs = "b";
  await tick();
  await tick();
  expect(st.reads).toBe(0);
});

test("a page whose own answer failed is read again, once", async () => {
  const st = watched();
  st.missed = true;
  await tick();
  await tick();
  expect(st.reads).toBe(1);
});
