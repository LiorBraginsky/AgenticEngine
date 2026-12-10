import { test, expect } from "bun:test";
import { DEFAULT_MEMORY_IDLE_MS, IdleConsolidator, memoryIdleMsFromEnv } from "./idle-consolidation.js";

test("memoryIdleMsFromEnv: default, explicit, 0 = off, bad values fall back to the default", () => {
  expect(memoryIdleMsFromEnv({})).toBe(DEFAULT_MEMORY_IDLE_MS);
  expect(memoryIdleMsFromEnv({ AGENTIC_MEMORY_IDLE_MS: " " })).toBe(DEFAULT_MEMORY_IDLE_MS);
  expect(memoryIdleMsFromEnv({ AGENTIC_MEMORY_IDLE_MS: "5000" })).toBe(5000);
  expect(memoryIdleMsFromEnv({ AGENTIC_MEMORY_IDLE_MS: "0" })).toBe(0);
  expect(memoryIdleMsFromEnv({ AGENTIC_MEMORY_IDLE_MS: "-1" })).toBe(DEFAULT_MEMORY_IDLE_MS);
  expect(memoryIdleMsFromEnv({ AGENTIC_MEMORY_IDLE_MS: "soon" })).toBe(DEFAULT_MEMORY_IDLE_MS);
});

async function until(cond: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("deadline");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("touch distills once after the delay; a second touch restarts the timer", async () => {
  const calls: string[] = [];
  const idle = new IdleConsolidator(30, async (id) => { calls.push(id); });
  idle.touch("a");
  idle.touch("a");
  await until(() => calls.length > 0);
  expect(calls).toEqual(["a"]);
  idle.stop();
});

test("idleMs 0, cancel and stop arm nothing (the consolidate callback is never called)", async () => {
  const calls: string[] = [];
  const off = new IdleConsolidator(0, async (id) => { calls.push(id); });
  off.touch("a");
  const idle = new IdleConsolidator(20, async (id) => { calls.push(id); });
  idle.touch("b");
  idle.cancel("b");
  idle.touch("c");
  idle.stop();
  idle.touch("d"); // after stop: ignored
  // A sentinel armed LAST with the same delay: timers fire in order, so once it fired, any timer
  // the calls above armed would have fired too (no fixed sleep).
  const sentinel: string[] = [];
  const s = new IdleConsolidator(20, async (id) => { sentinel.push(id); });
  s.touch("x");
  await until(() => sentinel.length > 0);
  expect(calls).toEqual([]);
  s.stop();
});

test("a failing consolidate is logged, never thrown", async () => {
  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  try {
    const idle = new IdleConsolidator(5, () => Promise.reject(new Error("boom")));
    idle.touch("a");
    await until(() => errors.length > 0);
    idle.stop();
  } finally {
    console.error = orig;
  }
});
