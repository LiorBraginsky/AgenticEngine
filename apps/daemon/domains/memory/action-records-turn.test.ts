import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { ThreadLifecycle } from "./thread-lifecycle.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { writeTurnRecords } from "./action-records.js";
import type { TurnAction } from "./memory-provider.js";

const opened: { store: MemoryStore; dir: string }[] = [];
afterEach(() => {
  for (const o of opened.splice(0)) {
    o.store.close();
    rmSync(o.dir, { recursive: true, force: true });
  }
});

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "action-records-turn-"));
  const store = new MemoryStore({ dataDir: dir });
  opened.push({ store, dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  return { store, gate, lifecycle: new ThreadLifecycle(store, gate) };
}

const used = (place: string): TurnAction => ({ tool: "x", outcome: "done", label: { kind: "connector", place, summary: "Used a tool" } });
const rows = (store: MemoryStore) => store.rawDb().query("SELECT role, content, input FROM messages ORDER BY rowid").all() as { role: string; content: string; input: string | null }[];
const records = (store: MemoryStore) => store.rawDb().query("SELECT message_id, kind, place, link FROM action_records ORDER BY rowid").all() as { message_id: string; kind: string; place: string; link: string | null }[];

test("records table gone: both messages are stored once, the turn ends and unbinds, the log names no content", () => {
  const { store, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s1", thread, 0, "voice");
  store.rawDb().exec("DROP TABLE action_records");
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    lifecycle.endTurn(thread, "s1", [{ role: "user", content: "SECRET-USER-WORDS" }, { role: "assistant", content: "SECRET-REPLY-WORDS", actions: [used("Tracker")] }]);
    expect(rows(store).map((r) => [r.role, r.content])).toEqual([["user", "SECRET-USER-WORDS"], ["assistant", "SECRET-REPLY-WORDS"]]);
    expect(rows(store)[0]!.input).toBe("voice");
    expect(lifecycle.threadForSession("s1")).toBeUndefined();
    const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("action records not written");
    expect(logged).not.toContain("SECRET");
  } finally {
    errors.mockRestore();
  }
});

test("the input mark aborts: the reply is still stored with its records, nothing twice", () => {
  const { store, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s1", thread, 0, "text");
  store.rawDb().exec("CREATE TRIGGER boom BEFORE UPDATE OF input ON messages BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    lifecycle.endTurn(thread, "s1", [{ role: "user", content: "hi" }, { role: "assistant", content: "yo", actions: [used("Tracker")] }]);
  } finally {
    errors.mockRestore();
  }
  expect(rows(store).map((r) => [r.role, r.content, r.input])).toEqual([["user", "hi", null], ["assistant", "yo", null]]);
  expect(records(store).map((r) => r.place)).toEqual(["Tracker"]);
  expect(lifecycle.threadForSession("s1")).toBeUndefined();
  lifecycle.endTurn(thread, "s1", []);
  expect(rows(store)).toHaveLength(2);
});

test("a later message's append throws: the user message stored before it keeps its input mark", () => {
  const { store, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s1", thread, 0, "voice");
  store.rawDb().exec("CREATE TRIGGER boom BEFORE INSERT ON messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  expect(() => lifecycle.endTurn(thread, "s1", [{ role: "user", content: "hi" }, { role: "assistant", content: "yo", actions: [used("Tracker")] }])).toThrow();
  expect(rows(store).map((r) => [r.role, r.content, r.input])).toEqual([["user", "hi", "voice"]]);
  expect(records(store)).toEqual([]);
});

test("a failed input mark is logged by id and class only, and the reply keeps its records", () => {
  const { store, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s1", thread, 0, "text");
  store.rawDb().exec("CREATE TRIGGER boom BEFORE UPDATE OF input ON messages BEGIN SELECT RAISE(ABORT, 'boom'); END;");
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    lifecycle.endTurn(thread, "s1", [{ role: "user", content: "SECRET-USER-WORDS" }, { role: "assistant", content: "yo", actions: [used("Tracker")] }]);
    const logged = errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("input mark not written");
    expect(logged).not.toContain("SECRET");
  } finally {
    errors.mockRestore();
  }
  expect(records(store).map((r) => r.place)).toEqual(["Tracker"]);
});

test("a replace drops the link only of remembered records of that exact fact id", () => {
  const { store } = fresh();
  const db = store.rawDb();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  const rec = (kind: "remembered" | "recalled", link: string) => ({ kind, place: "Memory", summary: "s", outcome: "done" as const, link, count: 1 });
  writeTurnRecords(db, { replyId: "r1", records: [rec("remembered", a), rec("remembered", b), rec("recalled", a)], userIds: [], replaced: [], now: 1 });
  writeTurnRecords(db, { replyId: "r2", records: [], userIds: [], replaced: [a], now: 2 });
  expect(records(store).map((r) => [r.kind, r.link === a ? "a" : r.link === b ? "b" : r.link])).toEqual([
    ["remembered", null],
    ["remembered", "b"],
    ["recalled", "a"],
  ]);
});

