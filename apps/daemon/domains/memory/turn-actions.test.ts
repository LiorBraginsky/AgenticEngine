import { expect, test } from "bun:test";
import { auditActionsByReply, RecalledFactLog, RememberedFactLog, ReplyActionLog, slotFinder, withReplyActions, type TailEntry } from "./turn-actions.js";
import type { MemoryActionEventRow } from "./store.js";

const entry = (id: string, role: "user" | "assistant", createdAt: number, sessionId = "s1"): TailEntry => ({
  id,
  sessionId,
  createdAt,
  message: { role, content: id },
});
const event = (action: string, outcome: string, created_at: number): MemoryActionEventRow => ({
  action,
  outcome,
  fact_text: "x",
  actor: "agent",
  created_at,
});

test("an audit event goes to the reply of the turn whose messages were stored right after it", () => {
  const entries = [entry("u1", "user", 100), entry("a1", "assistant", 100), entry("u2", "user", 200, "s2"), entry("a2", "assistant", 200, "s2")];
  const out = auditActionsByReply(entries, [event("remember", "applied", 150), event("forget", "refused-not_found", 160), event("reassert", "applied", 90)], true);
  expect(out.get("a2")).toEqual([
    { tool: "memory_remember", outcome: "done" },
    { tool: "memory_forget", outcome: "failed" },
  ]);
  expect(out.get("a1")).toEqual([{ tool: "memory_remember", outcome: "done" }]);
});

test("an event of a turn that stored no reply, or of a turn cut off before the tail, is left out", () => {
  // The failed turn stored its user message only; the next turn's reply must not get its action.
  const failed = [entry("u1", "user", 100, "s1"), entry("u2", "user", 200, "s2"), entry("a2", "assistant", 200, "s2")];
  expect(auditActionsByReply(failed, [event("remember", "applied", 90)], true).size).toBe(0);
  // Tail not complete: an event before the first entry may be an older turn's.
  const cut = [entry("u1", "user", 100), entry("a1", "assistant", 100)];
  expect(auditActionsByReply(cut, [event("remember", "applied", 90)], false).size).toBe(0);
  expect(auditActionsByReply(cut, [event("remember", "applied", 300)], true).size).toBe(0);
});

test("withReplyActions prefers the RAM log, falls back to the audit, and leaves user messages alone", () => {
  const entries = [entry("u1", "user", 1), entry("a1", "assistant", 1), entry("u2", "user", 2), entry("a2", "assistant", 2)];
  const logged = new Map([["a1", [{ tool: "calendar__add", outcome: "done" as const }]]]);
  const audited = new Map([
    ["a1", [{ tool: "memory_remember", outcome: "done" as const }]],
    ["a2", [{ tool: "memory_forget", outcome: "done" as const }]],
  ]);
  expect(withReplyActions(entries, logged, audited)).toEqual([
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1", actions: [{ tool: "calendar__add", outcome: "done" }] },
    { role: "user", content: "u2" },
    { role: "assistant", content: "a2", actions: [{ tool: "memory_forget", outcome: "done" }] },
  ]);
});

test("ReplyActionLog is bounded: oldest replies and least recently used threads go first", () => {
  const log = new ReplyActionLog();
  for (let i = 0; i < 65; i++) log.record("t0", `m${i}`, [{ tool: "x", outcome: "done" }]);
  expect(log.forThread("t0")?.size).toBe(60);
  expect(log.forThread("t0")?.has("m4")).toBe(false);
  log.record("t0", "ignored", []);
  expect(log.forThread("t0")?.has("ignored")).toBe(false);
  for (let t = 1; t <= 20; t++) log.record(`t${t}`, "m", [{ tool: "x", outcome: "done" }]);
  expect(log.forThread("t0")).toBeUndefined();
  expect(log.forThread("t20")?.size).toBe(1);
});

test("RecalledFactLog is bounded: past 500 replies the oldest recorded go first; ids are kept once", () => {
  const log = new RecalledFactLog();
  for (let i = 0; i < 502; i++) log.record(`m${i}`, ["f", "f", "g"]);
  expect(log.forReply("m0")).toBeUndefined();
  expect(log.forReply("m1")).toBeUndefined();
  expect(log.forReply("m2")).toEqual(["f", "g"]);
  expect(log.forReply("m501")).toEqual(["f", "g"]);
  // Recording a reply again makes it the newest: it outlives the ones recorded before it.
  log.record("m2", ["h"]);
  log.record("m502", ["f"]);
  expect(log.forReply("m2")).toEqual(["h"]);
  expect(log.forReply("m3")).toBeUndefined();
  log.record("m4", []);
  expect(log.forReply("m4")).toEqual(["f", "g"]);
});

test("slotFinder gives the first slot at or after an event, as a scan would, also when createdAt goes back", () => {
  const slots = [300, 100, 200, 500, 400, 500].map((createdAt) => ({ createdAt }));
  const slotOf = slotFinder(slots);
  for (const at of [0, 100, 150, 300, 301, 450, 500, 501]) expect(slotOf(at)).toBe(slots.findIndex((s) => s.createdAt >= at));
  expect(slotFinder([])(1)).toBe(-1);
});

test("RememberedFactLog keeps each reply's own remembered facts in call order, with the same bound", () => {
  const log = new RememberedFactLog();
  for (let i = 0; i < 501; i++) log.record(`m${i}`, [{ factId: `f${i}`, text: "x" }, { factId: `g${i}`, text: "y" }]);
  expect(log.forReply("m0")).toBeUndefined();
  expect(log.forReply("m500")).toEqual([{ factId: "f500", text: "x" }, { factId: "g500", text: "y" }]);
  log.record("m7", []);
  expect(log.forReply("m7")).toEqual([{ factId: "f7", text: "x" }, { factId: "g7", text: "y" }]);
});

test("RememberedFactLog drops a replaced fact from every reply and keeps the rest in order", () => {
  const log = new RememberedFactLog();
  log.record("m1", [{ factId: "a", text: "x" }, { factId: "b", text: "y" }]);
  log.record("m2", [{ factId: "a", text: "x" }]);
  log.dropReplaced(["a"]);
  expect(log.forReply("m1")).toEqual([{ factId: "b", text: "y" }]);
  expect(log.forReply("m2")).toBeUndefined();
  log.record("m3", [{ factId: "a", text: "x" }]);
  expect(log.forReply("m3")).toEqual([{ factId: "a", text: "x" }]);
});
