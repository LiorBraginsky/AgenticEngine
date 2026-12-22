import { test, expect, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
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
  // This test reproduces the reviewer's proof: two turns on the same thread must
  // produce EXACTLY 2 rows, not 3 (where turn-1's message appears at turn_index 0 AND 1).
  const { store, lifecycle } = fresh();

  // Turn 1: single-turn (no prior tail) — flush 1 message.
  const t1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "deploy is yeet.sh" });
  // bindSession stores hydratedCount=0 (no prior on turn 1).
  lifecycle.bindSession("s1", t1.threadId, t1.priorMessages.length);
  // finalMessages as the provider would return: just the 1 new message.
  lifecycle.endTurn(t1.threadId, "s1", [{ role: "user", content: "deploy is yeet.sh" }]);

  // Turn 2: reuse thread — provider returns hydrated tail PLUS new turn.
  const t2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "what's the deploy?", thread_id: t1.threadId });
  expect(t2.priorMessages).toEqual([{ role: "user", content: "deploy is yeet.sh" }]); // hydrated
  lifecycle.bindSession("s2", t2.threadId, t2.priorMessages.length); // hydratedCount=1
  // Provider re-attaches the hydrated tail + appends the new turn → finalMessages has 2 entries.
  const finalMessages = [...t2.priorMessages, { role: "user" as const, content: "what's the deploy?" }];
  lifecycle.endTurn(t2.threadId, "s2", finalMessages);

  // After two turns the thread must have EXACTLY 2 rows (not 3).
  const tail = store.readThreadTail(t1.threadId, 10);
  expect(tail).toEqual([
    { role: "user", content: "deploy is yeet.sh" },
    { role: "user", content: "what's the deploy?" },
  ]);
});

// ---- MF-02 Step 3: injection-point tests ----

test("a NEW thread is injected with the cross-thread distilled slice (injection-point)", async () => {
  const { store, lifecycle } = freshTL();
  // Thread A: state a fact, then distill it via the registration path (simulating a prior dismiss).
  // v2-03: distill() now returns DistillDelta; use registerDistiller + hook.dismiss instead of
  //        the old dumbTailProvider.distill(store, tA) + store.insertDistilledFacts(result.facts, ...).
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "deploy is yeet.sh" }], "sa");
  await hook.dismiss([tA]);
  // Thread B: a session_start with a fresh thread_id makes B and injects A's fact.
  // (Without a thread_id the turn would continue A, the current conversation.)
  const begin = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  expect(begin.priorMessages).toContainEqual({ role: "user", content: "[remembered] deploy is yeet.sh" });
});

test("injected cross-thread slice is NOT re-persisted into the new thread (delta-flush guard)", async () => {
  const { store, lifecycle } = freshTL();
  // Thread A: state a fact, distill it via registration path.
  // v2-03: distill() now returns DistillDelta; use registerDistiller + hook.dismiss instead of
  //        the old dumbTailProvider.distill(store, tA) + store.insertDistilledFacts(result.facts, ...).
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "fact A" }], "sa");
  await hook.dismiss([tA]);
  // Thread B (a fresh id, so not a continuation of A): beginTurn injects A's distilled fact.
  const b = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  lifecycle.bindSession("sb", b.threadId, b.priorMessages.length);
  // Provider re-attaches injected prefix + appends the user turn.
  lifecycle.endTurn(b.threadId, "sb", [...b.priorMessages, { role: "user", content: "hi" }]);
  // Only the delta ("hi") must be persisted — the injected slice is read-only context.
  const persisted = store.readThreadTail(b.threadId, 50).map((m) => m.content);
  expect(persisted).toEqual(["hi"]);
});

// ---- Task 3 Q1: role-derived authorship in endTurn ----

test("Q1: endTurn stamps role=user messages as human-authored and role=assistant as machine-authored", async () => {
  const { store, lifecycle } = fresh();
  const t = store.createThread();
  lifecycle.bindSession("sq1", t, 0);
  lifecycle.endTurn(t, "sq1", [
    { role: "user", content: "user turn" },
    { role: "assistant", content: "assistant turn" },
  ]);
  // Confirm user message is NOT quarantined (clean content, human-authored)
  const rows = store.rawDb().query("SELECT id, role FROM messages WHERE thread_id = ? ORDER BY turn_index ASC").all(t) as { id: string; role: string }[];
  expect(rows).toHaveLength(2);
  const userMsg = rows.find((r) => r.role === "user")!;
  const assistantMsg = rows.find((r) => r.role === "assistant")!;
  expect(store.isMessageQuarantined(userMsg.id)).toBe(false);
  expect(store.isMessageQuarantined(assistantMsg.id)).toBe(false);
  // Both messages must be stored (content correct)
  const tail = store.readThreadTail(t, 10);
  expect(tail).toEqual([
    { role: "user", content: "user turn" },
    { role: "assistant", content: "assistant turn" },
  ]);
  store.close();
});

// ---- v2-08 Step 1.1: known-thread turn injects cross-thread facts + delta-flush guard ----

test("v2-08: a KNOWN-thread turn ALSO injects the cross-thread distilled slice BEFORE the tail", async () => {
  const { store, lifecycle } = freshTL();
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, dumbTailProvider, new RuleBasedScanner());
  // Thread A: state + distill a fact (prior dismiss).
  const tA = store.createThread();
  store.appendMessages(tA, [{ role: "user", content: "deploy is yeet.sh" }], "sa");
  await hook.dismiss([tA]);
  // Thread B: turn 1 (new, a fresh id) — flush a turn so B becomes a KNOWN thread.
  const b1 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hi", thread_id: crypto.randomUUID() });
  lifecycle.bindSession("sb1", b1.threadId, b1.priorMessages.length);
  lifecycle.endTurn(b1.threadId, "sb1", [...b1.priorMessages, { role: "user", content: "hi" }]);
  // Thread B turn 2: KNOWN thread → must inject A's fact BEFORE B's own tail.
  const b2 = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "and now?", thread_id: b1.threadId });
  expect(b2.threadId).toBe(b1.threadId);
  expect(b2.priorMessages[0]).toEqual({ role: "user", content: "[remembered] deploy is yeet.sh" });
  expect(b2.priorMessages).toContainEqual({ role: "user", content: "hi" }); // the tail follows
  // The injected fact must NOT be re-persisted on this turn (delta-flush guard).
  lifecycle.bindSession("sb2", b2.threadId, b2.priorMessages.length);
  lifecycle.endTurn(b2.threadId, "sb2", [...b2.priorMessages, { role: "user", content: "and now?" }]);
  const persisted = store.readThreadTail(b1.threadId, 50).map((m) => m.content);
  expect(persisted).toEqual(["hi", "and now?"]); // no [remembered] row persisted
});

// ---- v2-07 Step 3.5: whenIdle timeout-branch (proceed-not-hang) ----

test("v2-07: whenIdle that never resolves times out and beginTurn still resolves (proceed-not-hang)", async () => {
  // Construct ThreadLifecycle with a short timeout (20ms) and a whenIdle that NEVER resolves.
  // Assert: console.error is called with the timeout message, AND beginTurn resolves
  // (proceed-not-hang) with the retrieved priorMessages (empty, as there are no prior facts).
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-timeout-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());

  // whenIdle that NEVER resolves (simulates an in-flight distill that hangs)
  const neverIdle = () => new Promise<void>(() => { /* intentionally never resolves */ });

  // Pass whenIdleTimeoutMs=20 to the constructor (the optional 5th param)
  const lifecycle = new ThreadLifecycle(store, gate, undefined, neverIdle, 20);

  const errSpy = spyOn(console, "error").mockImplementation(() => {});

  let resolved = false;
  const beginPromise = lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hello" })
    .then((result) => { resolved = true; return result; });

  const result = await beginPromise;

  // Must have resolved (proceed-not-hang)
  expect(resolved).toBe(true);

  // priorMessages is the retrieved slice (empty — no distilled facts in this fresh store)
  expect(Array.isArray(result.priorMessages)).toBe(true);

  // console.error must have been called with the timeout message
  const errorCalls = errSpy.mock.calls;
  const timeoutLogFound = errorCalls.some((call) =>
    typeof call[0] === "string" && call[0].includes("whenIdle timed out"),
  );
  expect(timeoutLogFound).toBe(true);

  errSpy.mockRestore();
  store.close();
});

// ---- §3.3a adoption exclusion: a forgotten thread (on disk from an earlier version) ----

test("§3.3a: session_start with a status='forgotten' id mints a FRESH thread; the husk is byte-untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mf01-tl-2e-"));
  const store = new MemoryStore({ dataDir: dir });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const lifecycle = new ThreadLifecycle(store, gate);
  // Seed a thread, then make it a 'forgotten' husk with a real UUID id
  const t = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "hello" });
  lifecycle.endTurn(t.threadId, "sess-a", [{ role: "user", content: "hello" }]);
  seedForgottenHusk(store, t.threadId);
  const db = store.rawDb();
  const huskBefore = JSON.stringify(
    db.query("SELECT status, title, last_active_at FROM threads WHERE thread_id=?").get(t.threadId),
  );
  // Re-summon with the erased id → must NOT adopt the husk; must mint a fresh distinct id
  const again = await lifecycle.beginTurn({ type: "session_start", trigger: "user", text: "again", thread_id: t.threadId });
  expect(again.threadId).not.toBe(t.threadId);            // RED on current code: it adopts the husk (===)
  expect(store.readThreadMeta(again.threadId)?.status).toBe("active");  // a genuinely new thread exists
  // Husk unchanged (status still forgotten, no new messages appended to it)
  expect(JSON.stringify(db.query("SELECT status, title, last_active_at FROM threads WHERE thread_id=?").get(t.threadId))).toBe(huskBefore);
  expect((db.query("SELECT COUNT(*) AS n FROM messages WHERE thread_id=? AND content!=?").get(t.threadId, REDACTION_MARKER) as { n: number }).n).toBe(0);
  store.close();
});

// ---- one conversation: a turn without thread_id continues the current conversation ----

/** Pin a thread's last_active_at so the order does not depend on the clock. */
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
  // A closed socket dismissed it: it is still the conversation to continue.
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
