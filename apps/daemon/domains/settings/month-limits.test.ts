import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type HeldGroup, type LimitAction, type MonthLimits, type UsageRow } from "@agentic/contracts";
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
  const at = { now: new Date(2026, 11, 25, 12).getTime(), from: 0, reads: 0, delivery: Promise.resolve(true) };
  const rows: UsageRow[] = [];
  const said: string[] = [];
  const asks: unknown[] = [];
  const freed: string[] = [];
  const local = new Set<HeldGroup>();
  const open = (): MonthLimitsWatch => new MonthLimitsWatch({
    settings,
    now: () => at.now,
    usage: (from) => { at.from = from; at.reads += 1; return { since: 1, rows }; },
    paid: (g) => !local.has(g),
    tell: ({ text, action }) => { said.push(text); asks.push(action.ask); return at.delivery; },
    free: (g) => freed.push(g),
  });
  return { settings, at, local, rows, said, asks, freed, open, limits: open(), limit: (next: MonthLimits["usd"]) => settings.save({ ...settings.get(), limits: { ...settings.get().limits, usd: next } }) };
}

const told = (): Promise<unknown> => new Promise((resolve) => { setImmediate(resolve); });

test("a reached limit is told once in a month, also after a restart, and again when a raised one is reached", async () => {
  const w = watch({ task: 2, conversation: 5 });
  w.rows.push(paid("task", 1.5));
  w.limits.check();
  expect(w.said).toStrictEqual([]);
  w.rows.push(paid("ritual", 0.5));
  w.limits.check();
  w.limits.check();
  await told();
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
  expect(w.said).toStrictEqual(["You reached your limits this month: $2 for tasks and $1 for conversation, so tasks wait for your answer."]);
  expect(w.asks).toStrictEqual([{ month: "2026-12", usd: { task: 2 } }]);
  expect([w.limits.waits("task"), w.limits.waits("memory"), w.freed]).toStrictEqual([true, false, []]);

  const { limits } = w.settings.get();
  w.settings.save({ ...w.settings.get(), limits: { ...limits!, goOn: { month: "2026-12", usd: { task: 2 } } } });
  w.limits.check();
  expect([w.limits.waits("task"), w.freed, w.said.length]).toStrictEqual([false, ["task"], 1]);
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
  expect([w.limits.waits("task"), w.limits.waits("memory"), w.said]).toStrictEqual([false, false, ["You reached your limits this month: $1 for everything and $1 for tasks."]]);
});

test("work that waits is asked about again once a day, from the morning on, until it is answered", () => {
  const w = watch({ memory: 1 }, "ask");
  w.rows.push(paid("memory", 1));
  const at = (day: number, hour: number): number => {
    w.at.now = new Date(2026, 11, day, hour).getTime();
    w.limits.check();
    return w.said.length;
  };
  expect([at(25, 23), at(26, 0), at(26, 7), at(26, 9), at(26, 20), at(27, 8)]).toStrictEqual([1, 1, 1, 2, 2, 3]);
  w.settings.save({ ...w.settings.get(), limits: { ...w.settings.get().limits!, goOn: { month: "2026-12", usd: { memory: 1 } } } });
  expect([at(28, 9), w.freed]).toStrictEqual([3, ["memory"]]);
});

test("limits reached together bring one card, and its yes covers every limit that holds the work", () => {
  const w = watch({ total: 20, task: 10 }, "ask");
  w.rows.push(paid("task", 10));
  w.limits.check();
  w.rows.push(paid("conversation", 10));
  w.limits.check();
  expect(w.said.slice(1)).toStrictEqual(["You reached your limits this month: $20 for everything and $10 for tasks, so tasks and memory wait for your answer."]);
  expect(w.asks[1]).toStrictEqual({ month: "2026-12", usd: { total: 20, task: 10 } });
  w.settings.save({ ...w.settings.get(), limits: { ...w.settings.get().limits!, goOn: w.asks[1] as { month: string; usd: object } } });
  w.limits.check();
  expect([w.freed, w.said.length]).toStrictEqual([["task", "memory"], 2]);
});

test("nothing is said to wait when its model costs nothing, and work goes on when its model stops costing", () => {
  const w = watch({ total: 5 }, "ask");
  w.local.add("task").add("memory");
  w.rows.push(paid("conversation", 5));
  w.limits.check();
  expect([w.said, w.asks]).toStrictEqual([["You reached your $5 limit for this month."], [undefined]]);
  w.local.delete("memory");
  w.limits.check();
  expect(w.said.slice(1)).toStrictEqual(["You reached your $5 limit for this month, so memory waits for your answer."]);
  w.local.add("memory");
  w.limits.check();
  expect(w.freed).toStrictEqual(["memory"]);
});

test("a yes at one amount says nothing about a lower limit set later", () => {
  const w = watch({ task: 20 }, "ask");
  w.settings.save({ ...w.settings.get(), limits: { usd: { task: 20 }, reached: "ask", goOn: { month: "2026-12", usd: { task: 20 } } } });
  w.rows.push(paid("task", 20));
  w.limits.check();
  expect(w.limits.waits("task")).toBe(false);
  w.limit({ task: 10 });
  w.limits.check();
  expect([w.limits.waits("task"), w.asks.at(-1)]).toStrictEqual([true, { month: "2026-12", usd: { task: 10 } }]);
});

test("the money is read once for a check and the work it lets through", () => {
  const w = watch({ total: 5, task: 2 }, "ask");
  w.rows.push(paid("task", 5));
  w.limits.check();
  for (const group of ["task", "memory", "task"] as const) w.limits.waits(group);
  expect(w.at.reads).toBe(1);
});

test("news that was not delivered is told after a restart", async () => {
  const w = watch({ task: 2 });
  w.at.delivery = Promise.resolve(false);
  w.rows.push(paid("task", 2));
  w.limits.check();
  await told();
  expect(w.settings.get().limits?.told).toBeUndefined();
  w.at.delivery = Promise.resolve(true);
  w.open().check();
  await told();
  expect([w.said.length, w.settings.get().limits?.told]).toStrictEqual([2, { month: "2026-12", usd: { task: 2 } }]);
});
