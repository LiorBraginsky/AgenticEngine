/**
 * Action records at the end of a turn and at forget: a failed records write never costs the turn's
 * messages, a replace unlinks only that fact's remembered records, and forgetting a turn's user
 * message deletes the records of every reply of that turn. Real store in a temporary folder.
 */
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
    expect(rows(store)[0]!.input).toBe("voice"); // the input mark is its own write and still lands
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
  // A second flush of the same session (a disconnect) has nothing bound and stores nothing more.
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

test("forgetting the user message of a turn with two replies deletes the records of both; other turns keep theirs", () => {
  const { store, gate, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s1", thread, 0, "text");
  lifecycle.endTurn(thread, "s1", [{ role: "user", content: "u1" }, { role: "assistant", content: "a1", actions: [used("One")] }, { role: "assistant", content: "a1b", actions: [used("OneB")] }]);
  lifecycle.bindSession("s2", thread, 0, "text");
  lifecycle.endTurn(thread, "s2", [{ role: "user", content: "u2" }, { role: "assistant", content: "a2", actions: [used("Two")] }]);
  expect(records(store).map((r) => r.place)).toEqual(["One", "OneB", "Two"]);
  const u1 = (store.rawDb().query("SELECT id FROM messages WHERE content = 'u1'").get() as { id: string }).id;
  expect(gate.forgetMessage(u1, { actor: "user", authored_by: "human" }).ok).toBe(true);
  expect(records(store).map((r) => r.place)).toEqual(["Two"]);
});

/** Three turns of one thread; the middle one has two user messages in a row before its reply. */
function twoUsersInARow() {
  const { store, gate, lifecycle } = fresh();
  const thread = store.createThread();
  lifecycle.bindSession("s0", thread, 0, "text");
  lifecycle.endTurn(thread, "s0", [{ role: "user", content: "u0" }, { role: "assistant", content: "a0", actions: [used("Before")] }]);
  lifecycle.bindSession("s1", thread, 0, "text");
  lifecycle.endTurn(thread, "s1", [{ role: "user", content: "u1" }, { role: "user", content: "u2" }, { role: "assistant", content: "a", actions: [used("Mid")] }]);
  lifecycle.bindSession("s2", thread, 0, "text");
  lifecycle.endTurn(thread, "s2", [{ role: "user", content: "u3" }, { role: "assistant", content: "a3", actions: [used("After")] }]);
  expect(records(store).map((r) => r.place)).toEqual(["Before", "Mid", "After"]);
  const idOf = (content: string) => (store.rawDb().query("SELECT id FROM messages WHERE content = ?").get(content) as { id: string }).id;
  const forget = (content: string) => expect(gate.forgetMessage(idOf(content), { actor: "user", authored_by: "human" }).ok).toBe(true);
  return { store, forget };
}

for (const which of ["u1", "u2", "a"]) {
  test(`two user messages in a row: forgetting ${which} deletes that reply's records and never a neighbouring turn's`, () => {
    const { store, forget } = twoUsersInARow();
    forget(which);
    expect(records(store).map((r) => r.place)).toEqual(["Before", "After"]);
  });
}

test("forgetting a neighbouring turn's messages never deletes the records of the turn with two user messages", () => {
  const { store, forget } = twoUsersInARow();
  forget("a0");
  expect(records(store).map((r) => r.place)).toEqual(["Mid", "After"]);
  forget("u3");
  expect(records(store).map((r) => r.place)).toEqual(["Mid"]);
  forget("u0");
  expect(records(store).map((r) => r.place)).toEqual(["Mid"]);
});

test("forgetting a message that got no reply never deletes the records of another session's reply after it", () => {
  const { store, gate, lifecycle } = fresh();
  const thread = store.createThread();
  const turn = (session: string, messages: Parameters<ThreadLifecycle["endTurn"]>[2]) => {
    lifecycle.bindSession(session, thread, 0, "text");
    lifecycle.endTurn(thread, session, messages);
  };
  turn("s1", [{ role: "user", content: "unanswered before a question" }]);
  turn("s2", [{ role: "user", content: "question" }, { role: "assistant", content: "answer", actions: [used("Answer")] }]);
  turn("s3", [{ role: "user", content: "unanswered before a greeting" }]);
  turn("s4", [{ role: "assistant", content: "greeting", actions: [used("Greeting")] }]);
  for (const content of ["unanswered before a question", "unanswered before a greeting"]) {
    const { id } = store.rawDb().query("SELECT id FROM messages WHERE content = ?").get(content) as { id: string };
    expect(gate.forgetMessage(id, { actor: "user", authored_by: "human" })).toEqual({ ok: true, erased: 1 });
    expect(records(store).map((r) => r.place)).toEqual(["Answer", "Greeting"]);
  }
});
