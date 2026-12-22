import { test, expect, afterEach, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, rmSync, existsSync, utimesSync, writeFileSync, statSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { acquireLock, chatgptLockPath } from "./file-lock.js";

let dirs: string[] = [];
function path(): string {
  const d = mkdtempSync(join(tmpdir(), "lock-"));
  dirs.push(d);
  return chatgptLockPath("test", d);
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const noSleep = () => Promise.resolve();

test("second taker waits; gets it once the first releases", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  expect(r1).not.toBeNull();
  expect(await acquireLock(p, { waitMs: 0, sleep: noSleep })).toBeNull();
  r1!.release();
  const r2 = await acquireLock(p, { waitMs: 0 });
  expect(r2).not.toBeNull();
  r2!.release();
  expect(existsSync(p)).toBe(false);
});

test("a live holder younger than the stale window is never taken over", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  // 29 s later by the clock, still inside the 30 s window.
  const later = Date.now() + 29_000;
  expect(await acquireLock(p, { waitMs: 0, now: () => later, sleep: noSleep })).toBeNull();
  r1!.release();
});

test("a stale file (crashed holder) is taken over", async () => {
  const p = path();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, "dead-owner");
  const old = new Date(Date.now() - 60_000);
  utimesSync(p, old, old);
  const r = await acquireLock(p, { waitMs: 0, sleep: noSleep });
  expect(r).not.toBeNull();
  r!.release();
});

test("release never removes a lock someone else now holds", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  rmSync(p); // taken over as stale elsewhere...
  const r2 = await acquireLock(p, { waitMs: 0 }); // ...and re-taken by another holder
  r1!.release(); // the old holder's late release
  expect(existsSync(p)).toBe(true);
  r2!.release();
});

test("the lock path follows the Keychain service, not the data dir", () => {
  expect(chatgptLockPath("agentic-engine", "/h")).toBe("/h/.agentic-engine/locks/agentic-engine.chatgpt-oauth.lock");
  expect(chatgptLockPath("a", "/h")).not.toBe(chatgptLockPath("b", "/h"));
});

test("a holder whose lock was taken over learns it (fencing)", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  expect(r1!.stillHeld()).toBe(true);
  const old = new Date(Date.now() - 60_000);
  utimesSync(p, old, old); // looks stale (e.g. the Mac slept)
  const r2 = await acquireLock(p, { waitMs: 0, sleep: noSleep });
  expect(r2).not.toBeNull();
  expect(r1!.stillHeld()).toBe(false);
  expect(r2!.stillHeld()).toBe(true);
  r1!.release();
  expect(existsSync(p)).toBe(true); // the late release left the new holder's lock alone
  r2!.release();
});

test("a slow live holder keeps its lock fresh (heartbeat), so it is not taken over", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0, staleMs: 300 });
  const old = new Date(Date.now() - 60_000);
  utimesSync(p, old, old);
  const deadline = Date.now() + 2_000;
  while (Date.now() - statSync(p).mtimeMs > 300 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  expect(await acquireLock(p, { waitMs: 0, staleMs: 300, sleep: noSleep })).toBeNull();
  r1!.release();
});

test("a heartbeat that cannot touch the lock file does not throw out of its timer", async () => {
  const p = path();
  const beats: Array<() => void> = [];
  const timers = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void) => {
    beats.push(fn);
    return setTimeout(() => {}, 0);
  }) as unknown as typeof setInterval);
  const touch = spyOn(fs, "utimesSync").mockImplementation(() => {
    throw new Error("the file went away");
  });
  try {
    const lock = await acquireLock(p, { waitMs: 0 });
    expect(beats).toHaveLength(1);
    expect(beats[0]!).not.toThrow();
    expect(touch).toHaveBeenCalledTimes(1);
    expect(lock!.stillHeld()).toBe(true);
    lock!.release();
  } finally {
    touch.mockRestore();
    timers.mockRestore();
  }
});
