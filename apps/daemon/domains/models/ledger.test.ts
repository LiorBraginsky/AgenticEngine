import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageReply } from "@agentic/contracts";
import { type Database, openDb } from "@agentic/kernel";
import { complete } from "./complete.js";
import { type ModelCaller, ModelLedger } from "./ledger.js";
import type { ModelClient, ModelEvent, ModelRef, ModelRequest } from "./types.js";

const REQ: ModelRequest = { system: "private system", messages: [{ role: "user", content: "private words" }], maxTokens: 10 };
const PAID: ModelRef = { provider: "anthropic", model: "claude-haiku-5-5" };
const LOCAL: ModelRef = { provider: "openai-compat", model: "gemma4:e4b", endpoint: "ollama", local: true };
const PLAN: ModelRef = { provider: "chatgpt", model: "gpt-6.2-sol" };
const DONE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 4 } };
const TASK: ModelCaller = { activity: "task", taskId: "t1" };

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

function client(ref: ModelRef, run: () => AsyncIterable<ModelEvent>): ModelClient {
  return { ref, capabilities: { tools: true, streaming: true, promptCaching: false }, stream: run };
}

function replies(ref: ModelRef, ...events: ModelEvent[]): ModelClient {
  return client(ref, async function* () {
    yield* events;
  });
}

const rows = (db: Database) => db.query("SELECT * FROM model_calls ORDER BY id").all() as Record<string, unknown>[];
const UNKNOWN = { input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, searches: null };

describe("a row for every call", () => {
  test("is saved as open before the model is asked, and closed with tokens and cost", async () => {
    const db = database();
    let t = 1000;
    const during: Record<string, unknown>[][] = [];
    const model = client(PAID, async function* () {
      during.push(rows(db));
      yield { type: "text", delta: "private answer" };
      yield DONE;
    });
    await complete(new ModelLedger(db, () => (t += 5)).record(model, TASK), REQ);
    const opened = { id: 1, started_at: 1005, activity: "task", task_id: "t1", provider: "anthropic", model: "claude-haiku-5-5", endpoint: null, billing: "metered" };
    expect(during).toStrictEqual([[{ ...opened, ...UNKNOWN, ended_at: null, state: "open", est_usd: null }]]);
    const closed = rows(db);
    expect(closed).toStrictEqual([
      { ...opened, ended_at: 1010, state: "done", input_tokens: 1000, output_tokens: 200, cache_read_tokens: 30, cache_write_tokens: 4, searches: 0, est_usd: 0.000201 },
    ]);
    expect(JSON.stringify(closed)).not.toContain("private");
  });

  test.each([
    ["the provider answers with an error", async (m: ModelClient) => void (await complete(m, REQ)), [{ type: "error", kind: "unavailable", detail: "x" }]],
    ["the reader walks away", async (m: ModelClient) => { for await (const ev of m.stream(REQ)) if (ev.type === "text") break; }, [{ type: "text", delta: "a" }, DONE]],
    ["the stream ends without a final event", async (m: ModelClient) => void (await complete(m, REQ)), [{ type: "text", delta: "a" }]],
  ] as Array<[string, (m: ModelClient) => Promise<void>, ModelEvent[]]>)("%s: the call is broken, its price unknown, a local one free", async (_name, use, events) => {
    const db = database();
    const ledger = new ModelLedger(db);
    await use(ledger.record(replies(PAID, ...events), TASK));
    await use(ledger.record(replies(LOCAL, ...events), TASK));
    expect(rows(db)).toMatchObject([
      { state: "broken", ...UNKNOWN, est_usd: null, billing: "metered" },
      { state: "broken", ...UNKNOWN, est_usd: 0, billing: "local", endpoint: "ollama" },
    ]);
    expect(ledger.spentOnTask("t1")).toStrictEqual({ usd: 0, unknown: 1 });
  });

  test("a client that throws closes its row too, and the error still reaches the caller", async () => {
    const db = database();
    const throwing = client(PAID, async function* () {
      yield { type: "text", delta: "a" };
      throw new Error("socket gone");
    });
    await expect(complete(new ModelLedger(db).record(throwing, TASK), REQ)).rejects.toThrow("socket gone");
    expect(rows(db)).toMatchObject([{ state: "broken", est_usd: null }]);
  });
});

test("whoever watches the money hears of a call only once its price is saved", async () => {
  const db = database();
  const ledger = new ModelLedger(db);
  const heard: (number | null)[] = [];
  ledger.onCounted(() => heard.push(ledger.spentOnTask("t1").usd));
  await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toBeGreaterThan(0);
});

describe("what a task spent", () => {
  test("adds up its own calls and counts the ones with an unknown price; a plan is not unknown", async () => {
    const db = database();
    const ledger = new ModelLedger(db);
    expect(ledger.spentOnTask("t1")).toStrictEqual({ usd: null, unknown: 0 });
    await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
    await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
    await complete(ledger.record(replies({ provider: "openai-compat", model: "no-price", endpoint: "far" }, DONE), TASK), REQ);
    await complete(ledger.record(replies(PLAN, DONE), TASK), REQ);
    await complete(ledger.record(replies(PAID, DONE), { activity: "task", taskId: "t2" }), REQ);
    await complete(ledger.record(replies(PAID, DONE), { activity: "conversation" }), REQ);
    const spent = ledger.spentOnTask("t1");
    expect(spent.usd).toBeCloseTo(0.000402, 9);
    expect(spent.unknown).toBe(1);
  });

  test("a call still open, such as one of a killed Engine, counts as unknown; an open local one is free", async () => {
    const ledger = new ModelLedger(database());
    const spent: unknown[] = [];
    for (const ref of [LOCAL, PAID]) {
      await complete(ledger.record(client(ref, async function* () {
        spent.push(ledger.spentOnTask(ref.provider));
        yield DONE;
      }), { activity: "task", taskId: ref.provider }), REQ);
    }
    expect(spent).toStrictEqual([{ usd: 0, unknown: 0 }, { usd: null, unknown: 1 }]);
  });

  test("the price the provider reports wins over our table", async () => {
    const db = database();
    const ledger = new ModelLedger(db);
    const usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, chargedUsd: 0.0123 };
    await complete(ledger.record(replies(PAID, { type: "done", stopReason: "end", usage }), TASK), REQ);
    expect(ledger.spentOnTask("t1")).toStrictEqual({ usd: 0.0123, unknown: 0 });
  });
});

describe("the database", () => {
  test("a second start keeps the rows and the format number", async () => {
    const db = database();
    await complete(new ModelLedger(db).record(replies(PAID, DONE), TASK), REQ);
    new ModelLedger(db);
    expect(rows(db)).toHaveLength(1);
    expect(db.query("PRAGMA user_version").get()).toStrictEqual({ user_version: 0 });
  });

  test("one written by a newer build is left alone: no table, a line in the log, and the model still answers", async () => {
    const db = database();
    db.exec("PRAGMA user_version = 2");
    const log = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => log.mockRestore());
    const ledger = new ModelLedger(db);
    expect((await complete(ledger.record(replies(PAID, DONE), TASK), REQ)).ok).toBe(true);
    expect(ledger.spentOnTask("t1")).toStrictEqual({ usd: null, unknown: 0 });
    expect(db.query("SELECT name FROM sqlite_master").all()).toStrictEqual([]);
    expect(db.query("PRAGMA user_version").get()).toStrictEqual({ user_version: 2 });
    expect(log.mock.calls).toStrictEqual([["[model-ledger] off: a newer version of Engine wrote this database"]]);
  });

  test("one that refuses the write does not stop the model's answer", async () => {
    const db = database();
    const ledger = new ModelLedger(db);
    db.exec("DROP TABLE model_calls");
    const log = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => log.mockRestore());
    expect((await complete(ledger.record(replies(PAID, DONE), TASK), REQ)).ok).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test("held by another program for a moment: the call waits and is saved", async () => {
    const db = database();
    const ledger = new ModelLedger(db);
    const other = Bun.spawn(
      [
        "bun",
        "-e",
        `const { Database } = require("bun:sqlite");
        const db = new Database(process.argv[1]);
        db.exec("BEGIN IMMEDIATE");
        console.log("held");
        setTimeout(() => { db.exec("COMMIT"); db.close(); }, 200);`,
        db.filename,
      ],
      { stdout: "pipe" },
    );
    cleanups.push(() => other.kill());
    const { value } = await other.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toContain("held");
    await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
    expect(rows(db)).toMatchObject([{ state: "done" }]);
    expect(await other.exited).toBe(0);
  });

  test("that cannot be prepared switches the ledger off, and the model still answers", async () => {
    const db = database();
    db.exec("CREATE VIEW model_calls AS SELECT 1 AS id");
    const log = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => log.mockRestore());
    const ledger = new ModelLedger(db);
    expect((await complete(ledger.record(replies(PAID, DONE), TASK), REQ)).ok).toBe(true);
    expect(log.mock.calls[0]?.[0]).toBe("[model-ledger] off:");
  });
});

describe("sums for Settings", () => {
  const UNKNOWN_USAGE: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null } };

  test("by model, kind of work and way of paying; what is not known is counted, never taken for zero", async () => {
    const db = database();
    let t = 0;
    const ledger = new ModelLedger(db, () => (t += 1));
    const run = (ref: ModelRef, caller: ModelCaller, ...events: ModelEvent[]) => complete(ledger.record(replies(ref, ...events), caller), REQ);
    await run(PAID, TASK, DONE);
    await run(PAID, TASK, DONE);
    await run(PAID, TASK, UNKNOWN_USAGE);
    await run(PAID, { activity: "conversation" }, UNKNOWN_USAGE);
    await run(LOCAL, TASK, DONE);
    await run(PLAN, TASK, DONE);
    const usage = ledger.usage(0);
    expect(UsageReply.parse(usage)).toStrictEqual(usage!);
    expect(usage).toStrictEqual({
      since: 1,
      rows: [
        { provider: "anthropic", model: "claude-haiku-5-5", endpoint: null, activity: "conversation", billing: "metered", calls: 1, tokens: { input: null, output: null, cacheRead: null, cacheWrite: null, unknownCalls: 1 }, cost: { usd: null, unknownCalls: 1 } },
        { provider: "anthropic", model: "claude-haiku-5-5", endpoint: null, activity: "task", billing: "metered", calls: 3, tokens: { input: 2000, output: 400, cacheRead: 60, cacheWrite: 8, unknownCalls: 1 }, cost: { usd: 0.000402, unknownCalls: 1 } },
        { provider: "chatgpt", model: "gpt-6.2-sol", endpoint: null, activity: "task", billing: "plan", calls: 1, tokens: { input: 1000, output: 200, cacheRead: 30, cacheWrite: 4, unknownCalls: 0 }, cost: { usd: null, unknownCalls: 0 } },
        { provider: "openai-compat", model: "gemma4:e4b", endpoint: "ollama", activity: "task", billing: "local", calls: 1, tokens: { input: 1000, output: 200, cacheRead: 30, cacheWrite: 4, unknownCalls: 0 }, cost: { usd: 0, unknownCalls: 0 } },
      ],
    });
  });

  test("a call that is open, was cut off or told only a part is counted as unknown, and each endpoint has its own row", async () => {
    const db = database();
    const ledger = new ModelLedger(db);
    const partly: ModelEvent = { type: "done", stopReason: "end", usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: null, cacheWriteTokens: null } };
    await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
    await complete(ledger.record(replies(PAID, partly), TASK), REQ);
    await complete(ledger.record(replies(PAID, { type: "error", kind: "unavailable", detail: "x" }), TASK), REQ);
    const open = ledger.record(replies(PAID, { type: "text", delta: "a" }, DONE), TASK).stream(REQ)[Symbol.asyncIterator]();
    await open.next();
    expect(rows(db).map((r) => r["state"])).toStrictEqual(["done", "done", "broken", "open"]);
    await complete(ledger.record(replies(LOCAL, DONE), TASK), REQ);
    await complete(ledger.record(replies({ ...LOCAL, endpoint: "lmstudio" }, DONE), TASK), REQ);
    const sums = ledger.usage(0)?.rows ?? [];
    expect(sums.map((r) => [r.endpoint, r.calls])).toStrictEqual([[null, 4], ["lmstudio", 1], ["ollama", 1]]);
    expect(sums[0]?.tokens).toStrictEqual({ input: 1005, output: 201, cacheRead: 30, cacheWrite: 4, unknownCalls: 3 });
    expect(sums[0]?.cost).toStrictEqual({ usd: 0.000201, unknownCalls: 3 });
    await open.return?.();
  });

  test("only calls that started in the asked time are summed, and the first call ever is still named", async () => {
    let t = 0;
    const ledger = new ModelLedger(database(), () => (t += 10));
    for (let i = 0; i < 3; i++) await complete(ledger.record(replies(PAID, DONE), TASK), REQ);
    expect(ledger.usage(30)?.rows.map((r) => r.calls)).toStrictEqual([2]);
    expect(ledger.usage(1000)).toStrictEqual({ since: 10, rows: [] });
    expect(new ModelLedger(database()).usage(0)).toStrictEqual({ since: null, rows: [] });
  });

  test("a ledger that is off has no sums to show", () => {
    const db = database();
    db.exec("PRAGMA user_version = 2");
    const said = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(new ModelLedger(db).usage(0)).toBeUndefined();
    } finally {
      said.mockRestore();
    }
  });
});
