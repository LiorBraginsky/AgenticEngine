import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Database } from "@agentic/kernel";
import { Hatch } from "./hatch.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { SCHEMA_DDL } from "./schema.js";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";

const WORD = "zebrafinch";
const PERSON = { actor: "user", authored_by: "human" } as const;
const dirs: string[] = [];
const open: { close(): void }[] = [];

afterEach(() => {
  for (const o of open.splice(0).reverse()) o.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "erased-text-"));
  dirs.push(dir);
  return dir;
}

function openStore(dir: string): MemoryStore {
  const store = new MemoryStore({ dataDir: dir });
  open.push(store);
  return store;
}

function openRaw(dir: string): Database {
  const db = openDb(join(dir, "memory.sqlite"));
  open.push(db);
  return db;
}

function addFact(store: MemoryStore, fact: string): string {
  return store.insertFact(
    { fact, canonical: fact, provenance: "thread:x", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [fact] },
    "test",
  );
}

function fill(store: MemoryStore): string {
  for (let i = 0; i < 20; i++) addFact(store, `plain fact number ${i}`);
  const id = addFact(store, `my bird is a ${WORD}`);
  for (let i = 20; i < 25; i++) addFact(store, `plain fact number ${i}`);
  return id;
}

function onDisk(dir: string, word: string = WORD): string[] {
  return ["memory.sqlite", "memory.sqlite-wal"].filter((f) => existsSync(join(dir, f)) && readFileSync(join(dir, f)).includes(word));
}

async function until(cond: () => boolean): Promise<void> {
  const end = Date.now() + 8_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error("deadline");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("a fact deleted in the Memory window leaves the database file and the WAL at once", () => {
  const dir = newDir();
  const store = openStore(dir);
  const id = fill(store);
  expect(onDisk(dir)).not.toEqual([]);
  new Hatch(store, new WriteGate(store, new RuleBasedScanner())).forgetFactById(id, PERSON);
  expect(onDisk(dir)).toEqual([]);
  expect(store.readFactById(id)).toBeNull();
  expect(store.searchFactsFts('"plain"', 50)).toHaveLength(25);
});

test("a delete inside a transaction is cleaned after it commits", async () => {
  const dir = newDir();
  const store = openStore(dir);
  fill(store);
  expect(store.deleteMachineFactsByForget("none", `my bird is a ${WORD}`)).toBe(1);
  await until(() => onDisk(dir).length === 0);
}, 15_000);

test("a delete that is rolled back keeps the fact", async () => {
  const dir = newDir();
  const store = openStore(dir);
  const id = fill(store);
  expect(() =>
    store.rawDb().transaction(() => {
      store.deleteFactById(id);
      throw new Error("undo");
    })(),
  ).toThrow("undo");
  await new Promise((r) => setTimeout(r, 0));
  expect(store.readFactById(id)?.fact).toContain(WORD);
  expect(store.searchFactsFts(`"${WORD}"`, 5)).toHaveLength(1);
});

test("while another reader holds the file the cleaning waits, then finishes by itself", async () => {
  const dir = newDir();
  const store = openStore(dir);
  const id = fill(store);
  const reader = openRaw(dir);
  reader.exec("BEGIN");
  reader.query("SELECT count(*) FROM distilled_facts").get();
  store.deleteFactById(id);
  expect(onDisk(dir)).not.toEqual([]);
  reader.exec("COMMIT");
  await until(() => onDisk(dir).length === 0);
}, 15_000);

test("text deleted by an older build leaves the file when the store opens", () => {
  const dir = newDir();
  const older = openDb(join(dir, "memory.sqlite"));
  older.exec(SCHEMA_DDL);
  for (const [id, text] of [["a", "plain fact"], ["b", `my bird is a ${WORD}`]] as const) {
    older.query("INSERT INTO distilled_facts (id, fact, provenance, authored_by) VALUES (?, ?, 'thread:x', 'machine')").run(id, text);
    older.query("INSERT INTO fact_fts (fact_id, canonical, topic) VALUES (?, ?, '')").run(id, text);
  }
  older.query("INSERT INTO message_fts (message_id, content) VALUES ('m', 'the oldmessageword')").run();
  older.query("DELETE FROM distilled_facts WHERE id = 'b'").run();
  older.query("DELETE FROM message_fts").run();
  older.close();
  expect(onDisk(dir)).not.toEqual([]);
  expect(onDisk(dir, "oldmessageword")).not.toEqual([]);

  const store = openStore(dir);
  expect(onDisk(dir)).toEqual([]);
  expect(onDisk(dir, "oldmessageword")).toEqual([]);
  expect(store.readDistilledFacts(50).map((f) => f.fact)).toEqual(["plain fact"]);
  expect(store.rawDb().query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
});

test("the one-time cleaning is done once; a start that could not do it leaves it to the next one", () => {
  const dir = newDir();
  const older = openRaw(dir);
  older.exec(SCHEMA_DDL);
  const format = () => (older.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  older.exec("BEGIN IMMEDIATE");
  openStore(dir).close();
  open.pop();
  older.exec("COMMIT");
  expect(format()).toBe(0);
  openStore(dir);
  expect(format()).toBe(1);
  older.exec("PRAGMA user_version = 2");
  openStore(dir);
  expect(format()).toBe(2);
});

test("a write waits for another writer; the cleaning after a delete does not hold the daemon", () => {
  const dir = newDir();
  const store = openStore(dir);
  const id = fill(store);
  const wait = () => store.rawDb().query("PRAGMA busy_timeout").get();
  expect(wait()).toEqual({ timeout: 1_000 });
  const reader = openRaw(dir);
  reader.exec("BEGIN");
  reader.query("SELECT count(*) FROM distilled_facts").get();
  const started = performance.now();
  store.deleteFactById(id);
  expect(performance.now() - started).toBeLessThan(900);
  expect(wait()).toEqual({ timeout: 1_000 });
  reader.exec("COMMIT");
});

test("a file another program holds at start is not cleaned, and the store still opens and works", () => {
  const dir = newDir();
  openStore(dir).close();
  open.pop();
  const other = openRaw(dir);
  other.exec("BEGIN IMMEDIATE");
  other.query("INSERT INTO threads (thread_id, created_at, last_active_at) VALUES ('t', 1, 1)").run();
  const store = openStore(dir);
  expect(store.readDistilledFacts(5)).toEqual([]);
  other.exec("COMMIT");
  addFact(store, "after the lock");
  expect(store.readDistilledFacts(5)).toHaveLength(1);
});
