import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, existsSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, chatgptLockPath } from "./file-lock.js";

let dirs: string[] = [];
function path(): string {
  const d = mkdtempSync(join(tmpdir(), "lock-"));
  dirs.push(d);
  return chatgptLockPath(d);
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
  r1!();
  const r2 = await acquireLock(p, { waitMs: 0 });
  expect(r2).not.toBeNull();
  r2!();
  expect(existsSync(p)).toBe(false);
});

test("a live holder younger than the stale window is never taken over", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  // 29 s later by the clock, still inside the 30 s window.
  const later = Date.now() + 29_000;
  expect(await acquireLock(p, { waitMs: 0, now: () => later, sleep: noSleep })).toBeNull();
  r1!();
});

test("a stale file (crashed holder) is taken over", async () => {
  const p = path();
  writeFileSync(p, "dead-owner");
  const old = new Date(Date.now() - 60_000);
  utimesSync(p, old, old);
  const r = await acquireLock(p, { waitMs: 0, sleep: noSleep });
  expect(r).not.toBeNull();
  r!();
});

test("release never removes a lock someone else now holds", async () => {
  const p = path();
  const r1 = await acquireLock(p, { waitMs: 0 });
  rmSync(p); // taken over as stale elsewhere...
  const r2 = await acquireLock(p, { waitMs: 0 }); // ...and re-taken by another holder
  r1!(); // the old holder's late release
  expect(existsSync(p)).toBe(true);
  r2!();
});
