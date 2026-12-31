import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageDaysReply, type UsageReply } from "@agentic/contracts";
import { type Database, openDb } from "@agentic/kernel";
import { complete } from "./complete.js";
import { ModelLedger } from "./ledger.js";
import type { ModelClient, ModelEvent, ModelRef } from "./types.js";

const PAID: ModelRef = { provider: "anthropic", model: "claude-haiku-5-5" };
const LOCAL: ModelRef = { provider: "openai-compat", model: "gemma4:e4b", endpoint: "ollama", local: true };
const PLAN: ModelRef = { provider: "chatgpt", model: "gpt-6.2-sol" };
const DONE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 4 } };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function database(): Database {
  const dir = mkdtempSync(join(tmpdir(), "model-ledger-"));
  const db = openDb(join(dir, "memory.sqlite"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }), () => db.close());
  return db;
}

function answers(ref: ModelRef): ModelClient {
  return {
    ref,
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream() {
      yield await Promise.resolve(DONE);
    },
  };
}

test("by day: each call counts on the local day it started, also at midnight and when the clock changes", () => {
  const probe = `
    import { openDb } from "@agentic/kernel";
    import { ModelLedger } from "${join(import.meta.dir, "ledger.ts")}";
    const starts = [new Date(2026, 9, 24, 23, 59, 59, 999), new Date(2026, 9, 25), new Date(2026, 9, 25, 23, 59), new Date(2026, 9, 26), new Date(2026, 9, 31, 23, 59), new Date(2026, 10, 1)].map(Number);
    let at = 0;
    const ledger = new ModelLedger(openDb(process.argv[1]), () => at);
    for (at of starts) await ledger.recordSpeech({ provider: "p", model: "m" }, async () => {});
    const days = (from) => ledger.usageByDay(from).rows.map((r) => [r.day, r.calls]);
    console.log(JSON.stringify({ hours: (starts[3] - starts[1]) / 3_600_000, all: days(0), later: days(starts[4]), whole: ledger.usageByDay(starts[4]) }));
  `;
  for (const [zone, hours] of [["Europe/Kyiv", 25], ["Asia/Tokyo", 24], ["America/Los_Angeles", 24]] as const) {
    const dir = mkdtempSync(join(tmpdir(), "model-ledger-days-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", probe, join(dir, "memory.sqlite")], { cwd: import.meta.dir, env: { ...process.env, TZ: zone } });
    const said = JSON.parse(stdout.toString() || `{"failed":${JSON.stringify(stderr.toString())}}`) as Record<string, unknown>;
    expect({ zone, ...said }).toMatchObject({
      zone, hours,
      all: [["2026-10-24", 1], ["2026-10-25", 2], ["2026-10-26", 1], ["2026-10-31", 1], ["2026-11-01", 1]],
      later: [["2026-10-31", 1], ["2026-11-01", 1]],
    });
    expect(UsageDaysReply.parse(said["whole"])).toStrictEqual(said["whole"] as UsageDaysReply);
  }
});

test("by day the sums are the same as without days", async () => {
  let t = Date.UTC(2026, 11, 30, 12);
  const ledger = new ModelLedger(database(), () => (t += 12 * 3_600_000));
  for (const ref of [PAID, PAID, LOCAL, PLAN]) await complete(ledger.record(answers(ref), { activity: "task", taskId: "t1" }), { system: "s", messages: [{ role: "user", content: "words" }], maxTokens: 10 });
  const sum = (rows: readonly UsageReply["rows"][number][]) => rows.reduce((n, r) => [n[0]! + r.calls, n[1]! + (r.cost.usd ?? 0), n[2]! + (r.tokens.input ?? 0)], [0, 0, 0]);
  const [plain, days] = [ledger.usage(0)!, ledger.usageByDay(0)!];
  expect(days.rows.length).toBeGreaterThan(plain.rows.length);
  expect([days.since, ...sum(days.rows)]).toStrictEqual([plain.since, ...sum(plain.rows)]);
});

test("a ledger that is off has no days to show", () => {
  const db = database();
  db.exec("PRAGMA user_version = 2");
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(new ModelLedger(db).usageByDay(0)).toBeUndefined();
  } finally {
    said.mockRestore();
  }
});
