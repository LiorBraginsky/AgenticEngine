import { test, expect } from "bun:test";
import { makeShutdown, parseDaemonPort, parseParentPid, settlePending, trackPending, watchParent } from "./lifecycle.js";

/** A manual repeating timer: tick() runs the scheduled callback once. */
function manualTimer() {
  let fn: (() => void) | null = null;
  return {
    every: (f: () => void) => {
      fn = f;
      return () => {
        fn = null;
      };
    },
    tick: () => fn?.(),
    get scheduled() {
      return fn !== null;
    },
  };
}

test("parseParentPid accepts a positive pid and rejects unset, garbage, 0 and 1", () => {
  expect(parseParentPid("4242")).toBe(4242);
  expect(parseParentPid(" 4242 ")).toBe(4242);
  expect(parseParentPid(undefined)).toBeNull();
  expect(parseParentPid("")).toBeNull();
  expect(parseParentPid("abc")).toBeNull();
  expect(parseParentPid("-5")).toBeNull();
  expect(parseParentPid("0")).toBeNull();
  expect(parseParentPid("1")).toBeNull(); // launchd/init: being its child means the app is gone
});

test("watchParent fires once when the parent changes, and not while it stays", () => {
  const t = manualTimer();
  let ppid = 100;
  let gone = 0;
  const stop = watchParent({ parentPid: 100, currentParentPid: () => ppid, onGone: () => gone++, every: t.every });
  t.tick();
  t.tick();
  expect(gone).toBe(0);
  ppid = 1; // reparented to launchd: the app died
  t.tick();
  expect(gone).toBe(1);
  expect(t.scheduled).toBe(false); // the poll stopped itself
  stop();
});

test("watchParent fires immediately, and schedules nothing, when the parent is already gone", () => {
  const t = manualTimer();
  let gone = 0;
  watchParent({ parentPid: 100, currentParentPid: () => 1, onGone: () => gone++, every: t.every });
  expect(gone).toBe(1);
  expect(t.scheduled).toBe(false);
});

test("watchParent's stop cancels the poll", () => {
  const t = manualTimer();
  const stop = watchParent({ parentPid: 100, currentParentPid: () => 100, onGone: () => {}, every: t.every });
  expect(t.scheduled).toBe(true);
  stop();
  expect(t.scheduled).toBe(false);
});

test("watchParent's default reads the real ppid (our parent is alive, so it does not fire)", () => {
  let gone = 0;
  const stop = watchParent({ parentPid: process.ppid, onGone: () => gone++, intervalMs: 10_000 });
  stop();
  expect(gone).toBe(0);
});

test("makeShutdown stops then exits 0, and a second signal does nothing", async () => {
  const calls: string[] = [];
  const shutdown = makeShutdown({
    stop: async () => void calls.push("stop"),
    exit: (c) => void calls.push(`exit:${c}`),
    log: () => {},
  });
  await shutdown("SIGTERM");
  await shutdown("SIGINT");
  expect(calls).toEqual(["stop", "exit:0"]);
});

test("makeShutdown exits 1 when stop() hangs past the timeout", async () => {
  const codes: number[] = [];
  const shutdown = makeShutdown({
    stop: () => new Promise<void>(() => {}),
    exit: (c) => void codes.push(c),
    timeoutMs: 10,
    log: () => {},
  });
  await shutdown("parent gone");
  expect(codes).toEqual([1]);
});

test("makeShutdown exits 1 when stop() throws", async () => {
  const codes: number[] = [];
  const origErr = console.error;
  console.error = () => {};
  try {
    const shutdown = makeShutdown({
      stop: () => Promise.reject(new Error("boom")),
      exit: (c) => void codes.push(c),
      log: () => {},
    });
    await shutdown("SIGTERM");
  } finally {
    console.error = origErr;
  }
  expect(codes).toEqual([1]);
});

test("parseDaemonPort accepts 0..65535 and rejects the rest", () => {
  expect(parseDaemonPort("0")).toBe(0);
  expect(parseDaemonPort("7777")).toBe(7777);
  expect(parseDaemonPort(undefined)).toBeNull();
  expect(parseDaemonPort("x")).toBeNull();
  expect(parseDaemonPort("70000")).toBeNull();
});

test("settlePending waits for tracked work, including work added while it waits", async () => {
  const pending = new Set<Promise<unknown>>();
  const order: string[] = [];
  let release!: () => void;
  const first = trackPending(pending, new Promise<void>((r) => (release = r)).then(() => void order.push("first")));
  const settled = settlePending(pending).then(() => void order.push("settled"));
  // A close handler that the stop has just scheduled registers before settlePending looks.
  void trackPending(pending, Promise.reject(new Error("distill failed"))).catch(() => order.push("failed"));
  release();
  await settled;
  await first;
  expect(order).toEqual(["failed", "first", "settled"]);
  expect(pending.size).toBe(0);
});

test("settlePending also waits for work that a finishing piece of work started", async () => {
  const pending = new Set<Promise<unknown>>();
  const order: string[] = [];
  const soon = () => new Promise<void>((r) => setTimeout(r, 0));
  const distill = () => soon().then(() => void order.push("distill"));
  void trackPending(pending, soon().then(soon).then(() => {
    order.push("persist");
    void trackPending(pending, distill());
  }));
  await settlePending(pending);
  order.push("settled");
  expect(order).toEqual(["persist", "distill", "settled"]);
});

test("settlePending waits for a close handler that was scheduled but had not registered its work yet", async () => {
  const pending = new Set<Promise<unknown>>();
  const order: string[] = [];
  setTimeout(() => {
    const dismiss = new Promise<void>((r) => setTimeout(r, 0)).then(() => void order.push("dismiss"));
    void trackPending(pending, dismiss);
  }, 0);
  await settlePending(pending);
  order.push("settled");
  expect(order).toEqual(["dismiss", "settled"]);
});
