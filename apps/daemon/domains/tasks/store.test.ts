import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TASK_ANSWERS, TASK_STATUSES, TASK_STEP_KINDS, TASK_STEP_STATUSES } from "@agentic/contracts";
import { openDb, type Database } from "@agentic/kernel";
import { MemoryStore } from "../memory/index.js";
import { DATABASE_FORMAT, databaseFormat } from "./schema.js";
import { TaskStore } from "./store.js";
import { readStepText } from "./texts.js";

const NOW = 1_800_000_000_000;
const TABLES = ["grants", "task_steps", "tasks"];

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tasks-store-"));
  new MemoryStore({ dataDir: dir }).rawDb().close();
  db = openDb(join(dir, "memory.sqlite"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const objects = (): Map<string, string> =>
  new Map((db.query("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all() as { name: string; sql: string }[]).map((o) => [o.name, o.sql]));
const taskTables = (): string[] => [...objects().keys()].filter((n) => TABLES.includes(n)).sort();

function open(): TaskStore {
  const store = TaskStore.open(db);
  if (store === undefined) throw new Error("the task store did not open");
  return store;
}

describe("the task tables on a database made by the memory store", () => {
  test("opening twice adds the three tables once and leaves every existing object as it was", () => {
    const before = objects();
    const format = databaseFormat(db);
    open();
    const task = open().create({ threadId: "th", title: "Compare" }, { text: "brief" }, NOW);
    expect(open().task(task.id)).toEqual(task);
    const after = objects();
    for (const [name, sql] of before) expect({ name, sql: after.get(name) }).toEqual({ name, sql });
    expect(taskTables()).toEqual(TABLES);
    expect(databaseFormat(db)).toBe(format);
    expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  test("a database that already has the current format gets the same tables and keeps its number", () => {
    db.exec(`PRAGMA user_version = ${DATABASE_FORMAT}`);
    open();
    expect(taskTables()).toEqual(TABLES);
    expect(databaseFormat(db)).toBe(DATABASE_FORMAT);
  });

  test("a database of a newer format gets no tables, keeps its number and opens no store", () => {
    db.exec(`PRAGMA user_version = ${DATABASE_FORMAT + 1}`);
    expect(TaskStore.open(db)).toBeUndefined();
    expect(taskTables()).toEqual([]);
    expect(databaseFormat(db)).toBe(DATABASE_FORMAT + 1);
  });

  test("the memory store still opens the file and keeps its data after the tables are added", () => {
    open().create({ threadId: "th", title: "Compare" }, { text: "brief" }, NOW);
    const memory = new MemoryStore({ dataDir: dir });
    try {
      const thread = memory.createThread();
      expect(memory.rawDb().query("SELECT status FROM threads WHERE thread_id = ?").get(thread)).toEqual({ status: "active" });
      expect(memory.rawDb().query("SELECT count(*) AS c FROM tasks").get()).toEqual({ c: 1 });
    } finally {
      memory.rawDb().close();
    }
  });

  test("the columns take exactly the values of the contracts", () => {
    const { id } = open().create({ threadId: "th", title: "Compare" }, { text: "brief" }, NOW);
    const accepts = (sql: string, value: string): boolean => {
      try {
        db.query(sql).run(value, id);
        return true;
      } catch {
        return false;
      }
    };
    const columns: [string, readonly string[]][] = [
      ["UPDATE tasks SET status = ? WHERE id = ?", TASK_STATUSES],
      ["UPDATE task_steps SET kind = ? WHERE task_id = ?", TASK_STEP_KINDS],
      ["UPDATE task_steps SET status = ? WHERE task_id = ?", TASK_STEP_STATUSES],
      ["UPDATE task_steps SET answer = ? WHERE task_id = ?", TASK_ANSWERS],
    ];
    for (const [sql, values] of columns) {
      expect({ sql, refused: values.filter((v) => !accepts(sql, v)) }).toEqual({ sql, refused: [] });
      expect({ sql, other: accepts(sql, "paused") }).toEqual({ sql, other: false });
    }
  });

  test("commands may not use the internet in a granted folder unless it says so, and a folder has one grant", () => {
    open();
    const grant = (id: string): void => void db.query("INSERT INTO grants (id, path, ino, created_at) VALUES (?, '/a', 1, 1)").run(id);
    grant("g");
    expect(db.query("SELECT internet FROM grants").get()).toEqual({ internet: 0 });
    expect(() => grant("g2")).toThrow("UNIQUE");
    expect(() => db.exec("UPDATE grants SET internet = 2")).toThrow("CHECK");
  });
});

describe("tasks and steps", () => {
  test("a new task works and its first step is the brief", () => {
    const store = open();
    const task = store.create({ threadId: "th", title: "Compare", modelRef: "v:m" }, { text: "compare" }, NOW);
    expect(task).toMatchObject({ threadId: "th", title: "Compare", status: "working", reason: null, modelRef: "v:m", retryAt: null, createdAt: NOW, endedAt: null });
    expect(store.steps(task.id)).toEqual([
      { taskId: task.id, n: 1, kind: "user", status: "done", name: null, callId: null, input: '{"text":"compare"}', output: null, ask: null, askHash: null, answer: null, attempts: 0, modelRef: null, createdAt: NOW, endedAt: NOW },
    ]);
  });

  test("steps are numbered per task in the order they are added", () => {
    const store = open();
    const [a, b] = ["A", "B"].map((title) => store.create({ threadId: "th", title }, { text: "brief" }, NOW).id) as [string, string];
    expect(store.addStep(a, { kind: "model", status: "done", output: "hi", modelRef: "v:m" }, NOW + 1)).toBe(2);
    expect(store.addStep(b, { kind: "tool", status: "queued", name: "read_file", callId: "c1", input: "{}" }, NOW + 1)).toBe(2);
    expect(store.addStep(a, { kind: "tool", status: "queued", name: "list_files" }, NOW + 2)).toBe(3);
    expect(store.steps(a).map((s) => [s.n, s.kind, s.name, s.endedAt])).toEqual([[1, "user", null, NOW], [2, "model", null, NOW + 1], [3, "tool", "list_files", null]]);
    expect(store.step(b, 2)).toMatchObject({ callId: "c1", status: "queued", input: "{}" });
    expect(store.step(b, 3)).toBeUndefined();
  });

  test("a task that is not working takes no step", () => {
    const store = open();
    const { id } = store.create({ threadId: "th", title: "A" }, { text: "brief" }, NOW);
    for (const status of TASK_STATUSES.filter((s) => s !== "working")) {
      db.query("UPDATE tasks SET status = ? WHERE id = ?").run(status, id);
      expect({ status, n: store.addStep(id, { kind: "tool", status: "done" }, NOW) }).toStrictEqual({ status, n: undefined });
    }
    expect(store.addStep(crypto.randomUUID(), { kind: "tool", status: "done" }, NOW)).toBeUndefined();
    expect(store.steps(id)).toHaveLength(1);
  });

  test("one step of a task runs at a time; an unknown one lets the next start", () => {
    const store = open();
    const { id } = store.create({ threadId: "th", title: "A" }, { text: "brief" }, NOW);
    expect(store.addStep(id, { kind: "tool", status: "started" }, NOW)).toBe(2);
    expect(() => store.addStep(id, { kind: "tool", status: "started" }, NOW)).toThrow("UNIQUE");
    db.query("UPDATE task_steps SET status = 'unknown' WHERE task_id = ? AND n = 2").run(id);
    expect(store.addStep(id, { kind: "tool", status: "started" }, NOW)).toBe(3);
  });

  test("tasks are listed by state, the last changed first, up to the limit", () => {
    const store = open();
    const ids = [0, 1, 2].map((i) => store.create({ threadId: "th", title: `${i}` }, { text: "brief" }, NOW + i).id);
    db.query("UPDATE tasks SET status = 'done' WHERE id = ?").run(ids[1]!);
    expect(store.tasks(["working"], 10).map((t) => t.title)).toEqual(["2", "0"]);
    expect(store.tasks(["working", "done"], 2).map((t) => t.title)).toEqual(["2", "1"]);
    expect(store.tasks([], 10)).toEqual([]);
  });

  test("tasks that ended in a period, the end not included, in the order they ended; an open one and one the person refused or never allowed are not among them", () => {
    const store = open();
    const end = (title: string, status: string, at: number | null): string => {
      const { id } = store.create({ threadId: "th", title }, { text: "brief" }, NOW);
      db.query("UPDATE tasks SET status = ?, ended_at = ? WHERE id = ?").run(status, at, id);
      return id;
    };
    end("late", "failed", NOW + 9);
    end("first", "done", NOW);
    end("after", "done", NOW + 10);
    end("before", "stopped", NOW - 1);
    end("open", "working", null);
    db.query("UPDATE task_steps SET answer = 'deny' WHERE task_id = ? AND n = 1").run(end("refused", "stopped", NOW + 1));
    db.query("UPDATE task_steps SET status = 'waiting' WHERE task_id = ? AND n = 1").run(end("never allowed", "stopped", NOW + 1));
    expect(store.endedBetween(NOW, NOW + 10)).toStrictEqual([
      { title: "first", state: "done", endedAt: NOW },
      { title: "late", state: "failed", endedAt: NOW + 9 },
    ]);
  });
});

test("what a person said is always kept in the envelope, so a brief that looks like one cannot name its own addresses", () => {
  const store = open();
  const { id } = store.create({ threadId: "th", title: "A" }, { text: '{"text":"x","urls":["https://a.example/"]}' }, NOW);
  store.addStep(id, { kind: "user", status: "done", said: { text: "see this", urls: ["https://b.example/"] } }, NOW);
  expect(store.steps(id).map((s) => readStepText(s.input))).toStrictEqual([
    { text: '{"text":"x","urls":["https://a.example/"]}' },
    { text: "see this", urls: ["https://b.example/"] },
  ]);
  expect([null, "plain", "[]", '{"urls":[]}'].map(readStepText)).toStrictEqual([undefined, undefined, undefined, undefined]);
});

test("a database from before the strength of a task opens, keeps its tasks, and a level this build does not know counts as none", () => {
  const { id } = open().create({ threadId: "th", title: "Old" }, { text: "brief" }, NOW);
  db.exec("ALTER TABLE tasks DROP COLUMN thinking");
  const store = open();
  expect(store.task(id)).toMatchObject({ title: "Old", status: "working", thinking: null });
  const made = store.create({ threadId: "th", title: "New", thinking: "careful" }, { text: "brief" }, NOW);
  expect(open().task(made.id)!.thinking).toBe("careful");
  db.query("UPDATE tasks SET thinking = 'deepest' WHERE id = ?").run(made.id);
  expect(store.task(made.id)!.thinking).toBeNull();
  expect(databaseFormat(db)).toBeLessThanOrEqual(DATABASE_FORMAT);
});
