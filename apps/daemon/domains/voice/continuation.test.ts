import { afterEach, expect, jest, test } from "bun:test";
import { ContinuationWindow, LINK_WAIT_MS, TurnGate, type GateTaker } from "./continuation.js";

const gates: TurnGate[] = [];
afterEach(() => {
  for (const g of gates.splice(0)) g.settleAll();
  jest.useRealTimers();
});

function setup() {
  let clock = 1_000_000;
  const kept: string[] = [];
  const window = new ContinuationWindow(3000, (id) => kept.push(id));
  let ticks = 0;
  const taker: GateTaker = { window, tick: () => ticks++ };
  const gate = new TurnGate(() => taker, () => clock);
  gates.push(gate);
  return { window, gate, kept, ticks: () => ticks, advance: (ms: number) => (clock += ms), now: () => clock };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("the brain asks before its turn_link arrived: the gate waits for the link, then for the window", async () => {
  const t = setup();
  t.window.ended("half", t.now(), false);
  let answer: boolean | undefined;
  const asked = t.gate.kept("cid");
  expect(asked).toBeDefined();
  void asked!.then((k) => (answer = k));
  await settle();
  expect(answer).toBeUndefined();
  t.gate.link("half", "cid");
  await settle();
  expect(answer).toBeUndefined();
  expect(t.window.continued(t.now() + 1500)).toBe("half");
  await settle();
  expect(answer).toBe(false);
});

test("no spoken turn open: an unlinked brain session (typed) is not gated", () => {
  const t = setup();
  expect(t.gate.kept("typed")).toBeUndefined();
  t.window.ended("a", t.now(), false);
  t.gate.link("a", "cid-a");
  expect(t.gate.kept("typed")).toBeUndefined();
});

test("a linked turn kept when its window passes resolves true", async () => {
  const t = setup();
  t.window.ended("a", t.now(), false);
  t.gate.link("a", "cid-a");
  const fate = t.gate.kept("cid-a")!;
  t.advance(3000);
  t.window.due(t.now(), undefined);
  expect(await fate).toBe(true);
  expect(t.kept).toEqual(["a"]);
});

test("a taken-back or kept turn answers at once; an unknown one counts as kept", async () => {
  const t = setup();
  t.window.ended("a", t.now(), false);
  t.window.continued(t.now() + 100);
  t.gate.link("a", "cid-a");
  expect(await t.gate.kept("cid-a")!).toBe(false);
  t.window.ended("b", t.now(), true);
  t.gate.link("b", "cid-b");
  expect(await t.gate.kept("cid-b")!).toBe(true);
  expect(t.window.fate("never-seen")).toBe("kept");
});

test("the session stops: a brain waiting for its window may act; an unrelated one woken by a link is not gated", async () => {
  const t = setup();
  t.window.ended("a", t.now(), false);
  const forLink = t.gate.kept("unlinked")!;
  t.gate.link("a", "cid-a");
  const forWindow = t.gate.kept("cid-a")!;
  t.gate.settleAll();
  expect(await forWindow).toBe(true);
  expect(await forLink).toBe(true);
});

test("the turn is taken back before its brain asks and before its link arrives: the brain still hears false", async () => {
  const t = setup();
  t.window.ended("half", t.now(), false);
  t.window.continued(t.now() + 50);
  const asked = t.gate.kept("cid");
  expect(asked).toBeDefined();
  t.gate.link("half", "cid");
  expect(await asked!).toBe(false);
});

test("stopping wakes a brain still waiting for a link: it may act", async () => {
  jest.useFakeTimers();
  const t = setup();
  t.window.ended("a", t.now(), false);
  let answer: boolean | undefined;
  void t.gate.kept("unlinked")!.then((k) => (answer = k));
  t.gate.settleAll();
  await settle();
  expect(answer).toBe(true);
});

test("a link that never arrives holds the brain for the link wait only, then it may act", async () => {
  jest.useFakeTimers();
  const t = setup();
  t.window.ended("a", t.now(), false);
  let answer: boolean | undefined;
  void t.gate.kept("unlinked")!.then((k) => (answer = k));
  jest.advanceTimersByTime(LINK_WAIT_MS - 1);
  await settle();
  expect(answer).toBeUndefined();
  jest.advanceTimersByTime(1);
  await settle();
  expect(answer).toBe(true);
});

test("how a turn came in: only words sent to the app and not linked yet are waited for, and never longer than the link wait", async () => {
  jest.useFakeTimers();
  const t = setup();
  expect(t.gate.linked("typed")).toBeUndefined();
  t.gate.sentToApp("spoken");
  let known = 0;
  void t.gate.linked("typed")!.then(() => known++);
  jest.advanceTimersByTime(LINK_WAIT_MS - 1);
  await settle();
  expect(known).toBe(0);
  jest.advanceTimersByTime(1);
  await settle();
  expect(known).toBe(1);
  expect(t.gate.linked("a later one")).toBeUndefined();
  t.gate.sentToApp("taken back");
  t.gate.retracted("taken back");
  expect(t.gate.linked("typed after it")).toBeUndefined();
  t.gate.sentToApp("spoken");
  void t.gate.linked("cid")!.then(() => known++);
  t.gate.link("spoken", "cid");
  await settle();
  expect(known).toBe(2);
  expect(t.gate.linked("cid")).toBeUndefined();
  expect(t.gate.linked("typed again")).toBeUndefined();
});

test("giving up on one spoken turn does not give up on the next one, sent while waiting", async () => {
  jest.useFakeTimers();
  const t = setup();
  t.gate.sentToApp("first");
  void t.gate.linked("typed");
  t.gate.sentToApp("second");
  jest.advanceTimersByTime(LINK_WAIT_MS);
  await settle();
  expect(t.gate.linked("cid")).toBeDefined();
});
