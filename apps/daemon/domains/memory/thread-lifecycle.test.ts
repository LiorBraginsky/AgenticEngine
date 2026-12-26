import { test, expect, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { SessionMessage } from "./memory-provider.js";
import { MemoryStore } from "./store.js";
import { WriteGate, REDACTION_MARKER } from "./write-gate.js";
import { ThreadLifecycle } from "./thread-lifecycle.js";
import { seedForgottenHusk } from "./forgotten-husk.fixture.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { RuleBasedScanner, type ScanInput } from "./scanner/memory-scanner.js";
import { ConsolidationHook } from "./consolidation-hook.js";
import { registerDistiller } from "./distiller-registration.js";

const dumbTailProvider = new DumbTailProvider();

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-"));
  const store = new MemoryStore({ dataDir: dir });
  return { store, lifecycle: new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner())) };
}

function freshTL() {
  const dir = mkdtempSync(join(tmpdir(), "mf02-tl-"));
  const store = new MemoryStore({ dataDir: dir });
  const lifecycle = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()), dumbTailProvider);
  return { store, lifecycle };
}

test("no thread_id and no thread yet makes a NEW thread; prior tail is empty", async () => {
  const { lifecycle } = fresh();
  const begin = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi" });
  expect(typeof begin.threadId).toBe("string");
  expect(begin.priorMessages).toEqual([]);
});

test("unknown thread_id ALSO mints a new thread (graceful, never throws)", async () => {
  const { lifecycle } = fresh();
  const begin = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: "does-not-exist" });
  expect(begin.threadId).not.toBe("does-not-exist");
  expect(begin.priorMessages).toEqual([]);
});

test("turn 1 flush → turn 2 with that thread_id hydrates turn-1's messages (within-thread multi-turn)", async () => {
  const { lifecycle } = fresh();
  const t1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "deploy is yeet.sh" });
  lifecycle.endTurn(t1.threadId, "sess-1", [{ role: "user", content: "deploy is yeet.sh" }]);
  const t2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "what's the deploy?", thread_id: t1.threadId });
  expect(t2.threadId).toBe(t1.threadId);
  expect(t2.priorMessages).toEqual([{ role: "user", content: "deploy is yeet.sh" }]);
});

test("session_id→thread_id mapping resolves later turns, then is cleaned up", async () => {
  const { lifecycle } = fresh();
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "x" });
  lifecycle.bindSession("sess-9", t.threadId, 0);
  expect(lifecycle.threadForSession("sess-9")).toBe(t.threadId);
  lifecycle.endTurn(t.threadId, "sess-9", [{ role: "user", content: "x" }]);
  expect(lifecycle.threadForSession("sess-9")).toBeUndefined();
});

test("endTurn flushes only the DELTA (new messages this turn), not the hydrated prefix (Finding 1 — double-persist guard)", async () => {
  const { store, lifecycle } = fresh();

  const t1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "deploy is yeet.sh" });
  lifecycle.bindSession("s1", t1.threadId, t1.priorMessages.length);
  lifecycle.endTurn(t1.threadId, "s1", [{ role: "user", content: "deploy is yeet.sh" }]);

  const t2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "what's the deploy?", thread_id: t1.threadId });
  expect(t2.priorMessages).toEqual([{ role: "user", content: "deploy is yeet.sh" }]);
  lifecycle.bindSession("s2", t2.threadId, t2.priorMessages.length);
  const finalMessages = [...t2.priorMessages, { role: "user" as const, content: "what's the deploy?" }];
  lifecycle.endTurn(t2.threadId, "s2", finalMessages);

  const tail = store.readThreadTail(t1.threadId, 10);
  expect(tail).toEqual([
    { role: "user", content: "deploy is yeet.sh" },
    { role: "user", content: "what's the deploy?" },
  ]);
});

test("a NEW thread is injected with the cross-thread distilled slice (injection-point)", async () => {
  const { store, lifecycle } = freshTL();
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "deploy is yeet.sh" }], "sa");
  await hook.dismiss([tA]);
  const begin = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  expect(begin.priorMessages).toContainEqual({ role: "user", content: "[remembered] deploy is yeet.sh", saved: expect.stringMatching(/^\d{4}-\d{2}$/) });
});

test("injected cross-thread slice is NOT re-persisted into the new thread (delta-flush guard)", async () => {
  const { store, lifecycle } = freshTL();
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "fact A" }], "sa");
  await hook.dismiss([tA]);
  const b = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  lifecycle.bindSession("sb", b.threadId, b.priorMessages.length);
  lifecycle.endTurn(b.threadId, "sb", [...b.priorMessages, { role: "user", content: "hi" }]);
  const persisted = store.readThreadTail(b.threadId, 50).map((m) => m.content);
  expect(persisted).toEqual(["hi"]);
});

test("v2-08: a KNOWN-thread turn ALSO injects the cross-thread distilled slice BEFORE the tail", async () => {
  const { store, lifecycle } = freshTL();
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "deploy is yeet.sh" }], "sa");
  await hook.dismiss([tA]);
  const b1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  lifecycle.bindSession("sb1", b1.threadId, b1.priorMessages.length);
  lifecycle.endTurn(b1.threadId, "sb1", [...b1.priorMessages, { role: "user", content: "hi" }]);
  const b2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "and now?", thread_id: b1.threadId });
  expect(b2.threadId).toBe(b1.threadId);
  expect(b2.priorMessages[0]).toEqual({ role: "user", content: "[remembered] deploy is yeet.sh", saved: expect.stringMatching(/^\d{4}-\d{2}$/) });
  expect(b2.priorMessages).toContainEqual({ role: "user", content: "hi" });
  lifecycle.bindSession("sb2", b2.threadId, b2.priorMessages.length);
  lifecycle.endTurn(b2.threadId, "sb2", [...b2.priorMessages, { role: "user", content: "and now?" }]);
  const persisted = store.readThreadTail(b1.threadId, 50).map((m) => m.content);
  expect(persisted).toEqual(["hi", "and now?"]);
});

test("v2-07: whenIdle that never resolves times out and beginTurn still resolves (proceed-not-hang)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-timeout-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());

  const neverIdle = () => new Promise<void>(() => {});

  const lifecycle = new ThreadLifecycle(store, gate, undefined, neverIdle, 20);

  const errSpy = spyOn(console, "error").mockImplementation(() => {});

  let resolved = false;
  const beginPromise = lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hello" })
    .then((result) => { resolved = true; return result; });

  const result = await beginPromise;

  expect(resolved).toBe(true);

  expect(Array.isArray(result.priorMessages)).toBe(true);

  const errorCalls = errSpy.mock.calls;
  const timeoutLogFound = errorCalls.some((call) =>
    typeof call[0] === "string" && call[0].includes("whenIdle timed out"),
  );
  expect(timeoutLogFound).toBe(true);

  errSpy.mockRestore();
  store.close();
});

test("§3.3a: session_start with a status='forgotten' id mints a FRESH thread; the husk is byte-untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-2e-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const lifecycle = new ThreadLifecycle(store, gate);
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hello" });
  lifecycle.endTurn(t.threadId, "sess-a", [{ role: "user", content: "hello" }]);
  seedForgottenHusk(store, t.threadId);
  const db = store.rawDb();
  const huskBefore = JSON.stringify(
    db.query("SELECT status, title, last_active_at FROM threads WHERE thread_id=?").get(t.threadId),
  );
  const again = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "again", thread_id: t.threadId });
  expect(again.threadId).not.toBe(t.threadId);
  expect(store.readThreadMeta(again.threadId)?.status).toBe("active");
  expect(JSON.stringify(db.query("SELECT status, title, last_active_at FROM threads WHERE thread_id=?").get(t.threadId))).toBe(huskBefore);
  expect((db.query("SELECT COUNT(*) AS n FROM messages WHERE thread_id=? AND content!=?").get(t.threadId, REDACTION_MARKER) as { n: number }).n).toBe(0);
  store.close();
});

function setLastActive(store: MemoryStore, threadId: string, at: number): void {
  store.rawDb().query("UPDATE threads SET last_active_at = ? WHERE thread_id = ?").run(at, threadId);
}

test("no thread_id and no thread yet: exactly one thread is made, and the next no-id turn continues it", async () => {
  const { store, lifecycle } = fresh();
  const t1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi" });
  expect(store.readThreadMeta(t1.threadId)?.status).toBe("active");
  lifecycle.bindSession("s1", t1.threadId, 0);
  lifecycle.endTurn(t1.threadId, "s1", [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
  const t2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "again" });
  expect(t2.threadId).toBe(t1.threadId);
  expect(t2.priorMessages).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
  expect((store.rawDb().query("SELECT COUNT(*) AS n FROM threads").get() as { n: number }).n).toBe(1);
  store.close();
});

test("no thread_id with existing threads continues the most recently active one (status dismissed included)", async () => {
  const { store, lifecycle } = fresh();
  const older = store.createThread();
  const newer = store.createThread();
  store.appendMessages(older, [{ role: "user", content: "old words" }], "so");
  store.appendMessages(newer, [{ role: "user", content: "new words" }], "sn");
  setLastActive(store, older, 1_000);
  setLastActive(store, newer, 2_000);
  store.rawDb().query("UPDATE threads SET status = 'dismissed' WHERE thread_id = ?").run(newer);
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "next" });
  expect(t.threadId).toBe(newer);
  expect(t.priorMessages).toEqual([{ role: "user", content: "new words" }]);
  store.close();
});

test("no thread_id: equal last_active_at picks the same thread every time (newer created_at, then larger id)", async () => {
  const { store, lifecycle } = fresh();
  const a = store.createThread();
  const b = store.createThread();
  const db = store.rawDb();
  db.query("UPDATE threads SET last_active_at = 5, created_at = 1 WHERE thread_id = ?").run(a);
  db.query("UPDATE threads SET last_active_at = 5, created_at = 2 WHERE thread_id = ?").run(b);
  expect((await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "x" })).threadId).toBe(b);
  db.query("UPDATE threads SET created_at = 2 WHERE thread_id = ?").run(a);
  const larger = a > b ? a : b;
  expect((await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "y" })).threadId).toBe(larger);
  store.close();
});

test("no thread_id skips a forgotten latest thread and continues the latest one not forgotten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-cur-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const lifecycle = new ThreadLifecycle(store, gate);
  const kept = store.createThread();
  const erased = store.createThread();
  store.appendMessages(kept, [{ role: "user", content: "kept words" }], "sk");
  store.appendMessages(erased, [{ role: "user", content: "erased words" }], "se");
  setLastActive(store, kept, 1_000);
  setLastActive(store, erased, 2_000);
  seedForgottenHusk(store, erased);
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "next" });
  expect(t.threadId).toBe(kept);
  expect(t.priorMessages).toEqual([{ role: "user", content: "kept words" }]);
  store.close();
});

test("no thread_id when every thread is forgotten makes a fresh thread (never reuses a husk)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-cur-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const lifecycle = new ThreadLifecycle(store, gate);
  const erased = store.createThread();
  store.appendMessages(erased, [{ role: "user", content: "erased words" }], "se");
  seedForgottenHusk(store, erased);
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "next" });
  expect(t.threadId).not.toBe(erased);
  expect(store.readThreadMeta(t.threadId)?.status).toBe("active");
  expect(t.priorMessages).toEqual([]);
  store.close();
});

test("an explicit thread_id still wins over the current conversation (known id continues, unknown UUID is adopted)", async () => {
  const { store, lifecycle } = fresh();
  const older = store.createThread();
  const newer = store.createThread();
  store.appendMessages(older, [{ role: "user", content: "old words" }], "so");
  setLastActive(store, older, 1_000);
  setLastActive(store, newer, 2_000);
  const known = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "x", thread_id: older });
  expect(known.threadId).toBe(older);
  expect(known.priorMessages).toEqual([{ role: "user", content: "old words" }]);
  const newId = crypto.randomUUID();
  const adopted = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "y", thread_id: newId });
  expect(adopted.threadId).toBe(newId);
  expect(adopted.priorMessages).toEqual([]);
  store.close();
});

test("endTurn has each message scanned under its own author: the user's as human, Engine's as machine", () => {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "authorship-")) });
  const scanned: ScanInput[] = [];
  const scanner = { id: "recording", scan: (input: ScanInput) => { scanned.push(input); return { ok: true as const }; } };
  const lifecycle = new ThreadLifecycle(store, new WriteGate(store, scanner));
  lifecycle.endTurn(store.createThread(), "s1", [{ role: "user", content: "question" }, { role: "assistant", content: "answer" }]);
  expect(scanned).toEqual([{ content: "question", authored_by: "human" }, { content: "answer", authored_by: "machine" }]);
  store.close();
});

test("a turn that replaced a fact takes that fact's Undo from the earlier reply, in memory and in its record", () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  const factId = crypto.randomUUID();
  const label = { kind: "remembered" as const, place: "Memory", summary: "Remembered a fact", factId };
  lifecycle.endTurn(t, "s1", [
    { role: "user", content: "remember Berlin" },
    { role: "assistant", content: "Done.", actions: [{ tool: "memory_remember", outcome: "done", label }], remembered: [{ factId, text: "lives in Berlin" }] },
  ]);
  const reply = store.readThreadTailMeta(t, 1)[0]!.id;
  const link = () => store.rawDb().query("SELECT link FROM action_records WHERE message_id = ?").get(reply);
  expect(lifecycle.rememberedFacts(reply)).toEqual([{ factId, text: "lives in Berlin" }]);
  expect(link()).toEqual({ link: factId });
  lifecycle.endTurn(t, "s2", [{ role: "user", content: "it is Munich now" }, { role: "assistant", content: "Done.", replaced: [factId] }]);
  expect(lifecycle.rememberedFacts(reply)).toBeUndefined();
  expect(link()).toEqual({ link: null });
  store.close();
});

test("after a restart a reply that used tools is still known to have used them, without their names, and one whose records are gone counts as such", async () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  const say = (session: string, actions?: SessionMessage["actions"]): void =>
    lifecycle.endTurn(t, session, [{ role: "user", content: "hi" }, { role: "assistant", content: "Done.", ...(actions ? { actions } : {}) }]);
  say("s1");
  say("s2", [{ tool: "notebook__read", outcome: "done", label: { kind: "connector", place: "Notebook", summary: "Used a tool" } }]);
  say("s3", [{ tool: "memory_search", outcome: "done", label: { kind: "tool", place: "Memory", summary: "Searched memory" } }]);
  say("s4", [{ tool: "memory_forget", outcome: "done", label: { kind: "forgot", place: "Memory", summary: "Forgot a fact" } }]);
  const marks = async (l: ThreadLifecycle): Promise<unknown[]> =>
    (await l.beginTurn({ type: "session_start", trigger: "user", thread_id: t })).priorMessages.filter((m) => m.role === "assistant").map((m) => m.usedUnknownTools);
  expect(await marks(lifecycle)).toStrictEqual([undefined, undefined, undefined, undefined]);
  const restarted = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()));
  expect(await marks(restarted)).toStrictEqual([undefined, true, true, undefined]);
  const [asked, reply] = store.readThreadTailMeta(t, 2);
  store.rawDb().query("UPDATE messages SET content = ? WHERE id = ?").run(REDACTION_MARKER, asked!.id);
  expect(await marks(restarted)).toStrictEqual([undefined, true, true, true]);
  store.rawDb().query("UPDATE messages SET content = 'hi' WHERE id = ?").run(asked!.id);
  store.rawDb().query("UPDATE messages SET created_at = ? WHERE id = ?").run(Date.now() - 91 * 24 * 60 * 60 * 1000, reply!.id);
  expect(await marks(restarted)).toStrictEqual([undefined, true, true, true]);
  store.close();
});

test("a long conversation drops its oldest messages in steps, so most turns begin with the same message", async () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  const firsts: string[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < 50; i++) {
    lifecycle.endTurn(t, `s${i}`, [{ role: "user", content: `q${i}` }, { role: "assistant", content: `a${i}` }]);
    const { priorMessages } = await lifecycle.beginTurn({ type: "session_start", trigger: "user", thread_id: t });
    firsts.push(priorMessages[0]!.content);
    sizes.push(priorMessages.length);
  }
  expect([...new Set(firsts)]).toStrictEqual(["q0", "q10", "q20"]);
  expect(Math.min(...sizes.slice(25))).toBe(50);
  expect(Math.max(...sizes)).toBe(68);
  store.close();
});

test("while the whole conversation is read, the first reply keeps what it did, also after a restart", async () => {
  const { store } = fresh();
  const t = store.createThread();
  const writer = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()));
  for (let i = 0; i < 30; i++) writer.endTurn(t, `s${i}`, [{ role: "user", content: "hi" }, { role: "assistant", content: "Done." }]);
  store.recordMemoryActionEvent({ thread_id: t, action: "remember", outcome: "applied", fact_text: "likes tea", actor: "agent" });
  const start = Date.now() - 60_000;
  store.rawDb().query("UPDATE messages SET created_at = ? + turn_index * 100").run(start);
  store.rawDb().query("UPDATE memory_action_events SET created_at = ?").run(start - 50);
  const restarted = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()));
  const { priorMessages } = await restarted.beginTurn({ type: "session_start", trigger: "user", thread_id: t });
  expect(priorMessages).toHaveLength(60);
  expect(priorMessages[1]!.actions).toStrictEqual([{ tool: "memory_remember", outcome: "done" }]);
  store.close();
});

test("when long old texts are left out, the first reply that stays keeps what it did, also after a restart", async () => {
  const { store } = fresh();
  const t = store.createThread();
  const writer = new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner()));
  for (let i = 0; i < 20; i++) writer.endTurn(t, `s${i}`, [{ role: "user", content: `q${i}` }, { role: "assistant", content: `${i} `.padEnd(2_000, "a") }]);
  const start = Date.now() - 60_000;
  store.rawDb().query("UPDATE messages SET created_at = ? + turn_index * 100").run(start);
  const read = async () => (await new ThreadLifecycle(store, new WriteGate(store, new RuleBasedScanner())).beginTurn({ type: "session_start", trigger: "user", thread_id: t })).priorMessages;
  const kept = await read();
  expect(kept.length).toBeLessThan(40);
  store.recordMemoryActionEvent({ thread_id: t, action: "remember", outcome: "applied", fact_text: "likes tea", actor: "agent" });
  store.rawDb().query("UPDATE memory_action_events SET created_at = ?").run(start + (40 - kept.length) * 100 - 50);
  expect((await read()).map((m) => m.actions)).toStrictEqual(kept.map((_, i) => (i === 1 ? [{ tool: "memory_remember", outcome: "done" }] : undefined)));
  store.close();
});

test("a history that would begin with a reply begins with the question before it", async () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  for (let i = 0; i < 5; i++) lifecycle.endTurn(t, `s${i}`, [{ role: "user", content: `q${i}` }, { role: "assistant", content: "a".repeat(9_000) }]);
  lifecycle.endTurn(t, "alone", [{ role: "user", content: "alone" }]);
  for (let i = 5; i < 10; i++) lifecycle.endTurn(t, `s${i}`, [{ role: "user", content: `q${i}` }, { role: "assistant", content: "a".repeat(9_000) }]);
  for (let i = 0; i < 9; i++) lifecycle.endTurn(t, `r${i}`, [{ role: "assistant", content: "a".repeat(9_000) }]);
  const { priorMessages } = await lifecycle.beginTurn({ type: "session_start", trigger: "user", thread_id: t });
  expect(priorMessages[0]!.role).toBe("user");
  expect(priorMessages.length).toBeLessThan(30);
  store.close();
});

test("long old texts are left out in steps, and the latest messages stay whatever their size", async () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  const seen: { first: string; count: number; chars: number }[] = [];
  const say = async (i: number, reply: string): Promise<void> => {
    lifecycle.endTurn(t, `s${i}`, [{ role: "user", content: `q${i}` }, { role: "assistant", content: reply }]);
    const { priorMessages } = await lifecycle.beginTurn({ type: "session_start", trigger: "user", thread_id: t });
    expect(priorMessages[0]!.role).toBe("user");
    expect(priorMessages.at(-1)!.content).toBe(reply);
    seen.push({ first: priorMessages[0]!.content, count: priorMessages.length, chars: priorMessages.reduce((n, m) => n + m.content.length, 0) });
  };
  for (let i = 0; i < 25; i++) await say(i, "a".repeat(2_000));
  expect(Math.max(...seen.map((s) => s.chars))).toBeLessThanOrEqual(24_000);
  expect(seen.at(-1)!.chars).toBeGreaterThan(14_000);
  const moves = seen.filter((s, i) => i > 0 && s.first !== seen[i - 1]!.first).length;
  expect(moves).toBeLessThanOrEqual(6);
  await say(25, "b".repeat(60_000));
  expect(seen.at(-1)!.count).toBeGreaterThanOrEqual(10);
  store.close();
});
