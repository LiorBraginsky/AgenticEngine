import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LimitAction, type MonthLimits, type UsageRow, withMark } from "@agentic/contracts";
import { MonthLimitsWatch } from "./month-limits.js";
import { SettingsStore } from "./store.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "month-limits-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const paid = (activity: UsageRow["activity"], usd: number): UsageRow => ({
  provider: "p", model: "m", endpoint: null, activity, billing: "metered", calls: 1,
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: 0 },
});

function watch(usd: MonthLimits["usd"], reached: LimitAction = "tell") {
  const settings = new SettingsStore(dir);
  settings.save({ ...settings.get(), limits: { usd, reached } });
  const at = { now: new Date(2026, 11, 25, 12).getTime(), from: 0 };
  const rows: UsageRow[] = [];
  const said: string[] = [];
  const asks: unknown[] = [];
  const freed: string[] = [];
  const open = (): MonthLimitsWatch => new MonthLimitsWatch({ settings, now: () => at.now, usage: (from) => { at.from = from; return { since: 1, rows }; }, tell: ({ text, action }) => { said.push(text); asks.push(action.ask); }, free: (g) => freed.push(g) });
  return { settings, at, rows, said, asks, freed, open, limits: open(), limit: (next: MonthLimits["usd"]) => settings.save({ ...settings.get(), limits: { ...settings.get().limits, usd: next } }) };
}

test("a reached limit is told once in a month, also after a restart, and again when a raised one is reached", () => {
  const w = watch({ task: 2, conversation: 5 });
  w.rows.push(paid("task", 1.5));
  w.limits.check();
  expect(w.said).toStrictEqual([]);
  w.rows.push(paid("ritual", 0.5));
  w.limits.check();
  w.limits.check();
  w.open().check();
  expect(w.said).toStrictEqual(["You reached your $2 limit for tasks this month."]);
  w.limit({ task: 2.5 });
  w.limits.check();
  expect(w.said).toHaveLength(1);
  w.rows.push(paid("task", 1));
  w.limits.check();
  expect(w.said.slice(1)).toStrictEqual(["You reached your $2.50 limit for tasks this month."]);
});

test("a new month counts from its own first day and tells again", () => {
  const w = watch({ total: 1 });
  w.rows.push(paid("conversation", 1));
  w.limits.check();
  expect(w.at.from).toBe(new Date(2026, 11, 1).getTime());
  w.at.now = new Date(2027, 0, 2).getTime();
  w.limits.check();
  expect(w.at.from).toBe(new Date(2027, 0, 1).getTime());
  expect(w.said).toStrictEqual(["You reached your $1 limit for this month.", "You reached your $1 limit for this month."]);
});

test("with no limit nothing is counted and nothing is told", () => {
  const w = watch({});
  w.rows.push(paid("task", 500));
  w.limits.check();
  expect([w.at.from, w.said]).toStrictEqual([0, []]);
});

test("Ask me holds tasks and memory and asks once; the yes counts for this month and this amount", () => {
  const w = watch({ task: 2, conversation: 1 }, "ask");
  w.rows.push(paid("task", 2), paid("conversation", 1));
  w.limits.check();
  w.limits.check();
  expect(w.said).toStrictEqual(["You reached your $2 limit for tasks this month, so tasks wait for your answer.", "You reached your $1 limit for conversation this month."]);
  expect(w.asks).toStrictEqual([{ limit: "task", month: "2026-12", usd: 2 }, undefined]);
  expect([w.limits.waits("task"), w.limits.waits("memory"), w.freed]).toStrictEqual([true, false, []]);

  const { limits } = w.settings.get();
  w.settings.save({ ...w.settings.get(), limits: { ...limits!, goOn: withMark(undefined, "2026-12", "task", 2) } });
  w.limits.check();
  expect([w.limits.waits("task"), w.freed, w.said.length]).toStrictEqual([false, ["task"], 2]);
  w.limit({ task: 3 });
  w.rows.push(paid("task", 1));
  w.limits.check();
  expect([w.limits.waits("task"), w.said.at(-1)]).toStrictEqual([true, "You reached your $3 limit for tasks this month, so tasks wait for your answer."]);
});

test("a question nobody answered is asked again after a restart", () => {
  const w = watch({ memory: 1 }, "ask");
  w.rows.push(paid("memory", 1));
  w.limits.check();
  w.open().check();
  expect(w.said).toStrictEqual(Array(2).fill("You reached your $1 limit for memory this month, so memory waits for your answer."));
});

test("Pause it holds until the next month, also when Engine was closed as the month turned", () => {
  const w = watch({ total: 5 }, "pause");
  w.rows.push(paid("conversation", 5));
  w.limits.check();
  expect(w.said).toStrictEqual(["You reached your $5 limit for this month, so tasks and memory wait until January."]);
  expect([w.asks, w.limits.waits("task"), w.limits.waits("memory")]).toStrictEqual([[undefined], true, true]);
  w.at.now = new Date(2027, 0, 1).getTime();
  w.rows.length = 0;
  const reopened = w.open();
  reopened.start();
  reopened.stop();
  expect([w.freed, reopened.waits("task")]).toStrictEqual([["task", "memory"], false]);
});

test("Only tell me holds nothing", () => {
  const w = watch({ total: 1, task: 1 });
  w.rows.push(paid("task", 9));
  w.limits.check();
  expect([w.limits.waits("task"), w.limits.waits("memory"), w.said.length]).toStrictEqual([false, false, 2]);
});
