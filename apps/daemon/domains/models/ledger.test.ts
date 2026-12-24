import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
