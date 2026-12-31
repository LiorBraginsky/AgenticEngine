import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import type { PeriodRecords, PeriodRecordInput } from "./period-records.js";
import { SCHEMA_DDL } from "./schema.js";
import { MemoryStore } from "./store.js";

const HOUR = 3_600_000;
const dirs: string[] = [];
const stores: MemoryStore[] = [];

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "period-records-"));
  dirs.push(dir);
  return dir;
}

function openStore(dir: string = newDir()): MemoryStore {
  const store = new MemoryStore({ dataDir: dir });
  stores.push(store);
  return store;
}

function recordsOf(store: MemoryStore): PeriodRecords {
  if (store.periodRecords === null) throw new Error("period records are off");
  return store.periodRecords;
}

function day(label: string, fromMs: number, texts: string[], tz = "Europe/Kyiv"): PeriodRecordInput {
  return { kind: "day", label, fromMs, toMs: fromMs + 24 * HOUR, tz, model: "fake:m", lines: texts.map((text) => ({ text, day: label })) };
}

function formatOf(dir: string): number {
  const db = openDb(join(dir, "memory.sqlite"));
  try {
    return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

test("after a flight two days may carry the same label, and both are kept", () => {
  const records = recordsOf(openStore());
  const first = records.save(day("2026-12-23", 0, ["met Dana", "wrote the plan"]), 1);
  const second = records.save(day("2026-12-23", 24 * HOUR, ["landed"], "America/Los_Angeles"), 2);
  expect(second).not.toBe(first);
  expect(records.linesOfDay("2026-12-23").map((l) => [l.recordId, l.text])).toEqual([
    [first, "met Dana"],
    [first, "wrote the plan"],
    [second, "landed"],
  ]);
});

test("a line is found by its own day, whatever period it stands in", () => {
  const records = recordsOf(openStore());
  records.save(
    {
      ...day("2026-W52", 0, []),
      kind: "week",
      lines: [
        { text: "met Dana", day: "2026-12-22" },
        { text: "wrote the plan", day: "2026-12-23" },
      ],
    },
    1,
  );
  expect(records.linesOfDay("2026-12-23")).toEqual([
    { recordId: expect.any(String), kind: "week", label: "2026-W52", text: "wrote the plan", day: "2026-12-23" },
  ]);
  expect(records.linesOfDay("2026-12-21")).toEqual([]);
});

test("a record is saved whole or not at all", () => {
  const store = openStore();
  const records = recordsOf(store);
  const broken = day("2026-12-23", 0, ["fine"]);
  expect(() => records.save({ ...broken, lines: [...broken.lines, { text: null as unknown as string, day: "2026-12-23" }] }, 1)).toThrow();
  expect(records.linesOfDay("2026-12-23")).toEqual([]);
  expect(store.rawDb().query("SELECT count(*) AS n FROM period_records").get()).toEqual({ n: 0 });
});

test("a file of an older build gets the tables and format 1, keeps its rows, and opens again unchanged", () => {
  const dir = newDir();
  const older = openDb(join(dir, "memory.sqlite"));
  older.exec(SCHEMA_DDL);
  older.query("INSERT INTO threads (thread_id, created_at, last_active_at) VALUES ('t', 1, 1)").run();
  const before = older.query("SELECT name, sql FROM sqlite_master ORDER BY name").all() as { name: string }[];
  older.close();
  const store = openStore(dir);
  recordsOf(store).save(day("2026-12-23", 0, ["kept"]), 1);
  const after = store.rawDb().query("SELECT name, sql FROM sqlite_master ORDER BY name").all() as { name: string }[];
  const added = after.filter((o) => !before.some((b) => b.name === o.name)).map((o) => o.name);
  expect(after.filter((o) => !added.includes(o.name))).toEqual(before);
  expect(added.filter((n) => !n.startsWith("sqlite_autoindex"))).toEqual(["idx_period_lines_day", "idx_period_records_kind", "period_line_embeddings", "period_line_embeddings_gone", "period_lines", "period_records"]);
  stores.pop();
  store.close();
  expect(formatOf(dir)).toBe(1);

  const again = openStore(dir);
  expect(recordsOf(again).linesOfDay("2026-12-23").map((l) => l.text)).toEqual(["kept"]);
  expect(again.listThreads().map((t) => t.thread_id)).toEqual(["t"]);
});

test("a file of a newer build keeps its format, gets no tables, and the conversation still works", () => {
  const dir = newDir();
  const newer = openDb(join(dir, "memory.sqlite"));
  newer.exec("PRAGMA user_version = 2");
  newer.close();
  const store = openStore(dir);
  expect(store.periodRecords).toBeNull();
  expect(store.rawDb().query("SELECT name FROM sqlite_master WHERE name LIKE 'period%'").all()).toEqual([]);
  expect(store.listThreads()).toEqual([]);
  expect(formatOf(dir)).toBe(2);
});

test("a file another program holds at the first start gets the tables at the next one", () => {
  const dir = newDir();
  const older = openDb(join(dir, "memory.sqlite"));
  try {
    older.exec(SCHEMA_DDL);
    older.exec("BEGIN IMMEDIATE");
    expect(openStore(dir).periodRecords).toBeNull();
    older.exec("COMMIT");
  } finally {
    older.close();
  }
  expect(formatOf(dir)).toBe(0);
  expect(openStore(dir).periodRecords).not.toBeNull();
  expect(formatOf(dir)).toBe(1);
});

test("when the one-time cleaning fails the tables still open and the format stays 0, so the next start cleans", () => {
  const dir = newDir();
  const older = openDb(join(dir, "memory.sqlite"));
  older.exec(SCHEMA_DDL);
  older.exec("DROP TABLE message_fts; CREATE TABLE message_fts (message_id TEXT, content TEXT)");
  older.close();
  expect(openStore(dir).periodRecords).not.toBeNull();
  expect(formatOf(dir)).toBe(0);
});

test("records made before Engine kept outside text out of them stay, and are not taken for clean ones", () => {
  const dir = newDir();
  const first = openStore(dir);
  recordsOf(first).save(day("2026-12-23", 0, ["kept"]), 1);
  first.rawDb().exec("ALTER TABLE period_records DROP COLUMN own_words");
  stores.pop();
  first.close();
  const store = openStore(dir);
  expect(recordsOf(store).linesOfDay("2026-12-23").map((l) => l.text)).toEqual(["kept"]);
  expect(store.rawDb().query("SELECT own_words FROM period_records").all()).toEqual([{ own_words: 0 }]);
});
