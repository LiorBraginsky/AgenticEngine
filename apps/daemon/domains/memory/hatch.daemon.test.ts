import { test, expect, beforeEach, afterEach } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { seedForgottenHusk } from "./forgotten-husk.fixture.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { ConsolidationHook } from "./consolidation-hook.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { registerDistiller } from "./distiller-registration.js";
import { Hatch } from "./hatch.js";
import { REDACTION_MARKER } from "./schema.js";
import { normalizeFactText } from "./providers/smart-distiller-provider.js";

let store: MemoryStore;
let gate: WriteGate;
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "mf05-hatch-"));
  store = new MemoryStore({ dataDir });
  gate = new WriteGate(store, new RuleBasedScanner());
});

afterEach(() => {
  store.close();
});

test("B1 no-downgrade: forgetFact on a bare message-UUID provenance leaves messages.content byte-INTACT and writes NO mutations row", async () => {
  const hatch = new Hatch(store, gate);
  const threadId = store.createThread();
  const [mid] = store.appendMessages(threadId, [{ role: "user", content: "real conversation content" }], "s1");

  hatch.forgetFact("favourite colour: blue", mid!, { actor: "user", authored_by: "human" });

  const db = store.rawDb();
  const msg = db.query("SELECT content FROM messages WHERE id = ?").get(mid!) as { content: string };
  expect(msg.content).toBe("real conversation content");
  const mut = db.query("SELECT id FROM mutations WHERE target_message_id = ?").get(mid!);
  expect(mut).toBeNull();
});

test("T1.1: view returns messages (roles/content) from real archive including tombstoned as REDACTION_MARKER", async () => {
  const hatch = new Hatch(store, gate);
  const hook = new ConsolidationHook(store);
  const dumbTail = new DumbTailProvider();
  registerDistiller(hook, store, dumbTail, new RuleBasedScanner());

  const threadId = store.createThread();
  const [mid1] = store.appendMessages(threadId, [{ role: "user", content: "hello from user" }], "s1");
  store.appendMessages(threadId, [{ role: "assistant", content: "hello from assistant" }], "s1");

  gate.forget(mid1!, { actor: "user", authored_by: "human" }, "test forget");

  await hook.dismiss([threadId]);

  const result = await hatch.view(threadId);

  expect(result.messages.length).toBe(2);
  const userMsg = result.messages.find((m) => m.role === "user");
  expect(userMsg).toBeDefined();
  expect(userMsg!.content).toBe(REDACTION_MARKER);

  const assistantMsg = result.messages.find((m) => m.role === "assistant");
  expect(assistantMsg).toBeDefined();
  expect(assistantMsg!.content).toBe("hello from assistant");

  expect(Array.isArray(result.distilledFacts)).toBe(true);

  expect(result.distillationEvents.length).toBeGreaterThan(0);
  expect(result.distillationEvents[0]!.trigger).toBe("distill");
});

test("T1.1: view distilledFacts includes facts from the real store", async () => {
  const hatch = new Hatch(store, gate);
  const hook = new ConsolidationHook(store);
  const dumbTail = new DumbTailProvider();
  registerDistiller(hook, store, dumbTail, new RuleBasedScanner());

  const threadId = store.createThread();
  store.appendMessages(threadId, [{ role: "user", content: "deploy is yeet.sh" }], "s1");

  await hook.dismiss([threadId]);

  const result = await hatch.view(threadId);

  expect(result.distilledFacts.some((f) => f.fact === "deploy is yeet.sh")).toBe(true);
});

test("T1.2(a) LOAD-BEARING: forgetFact(thread-level provenance) — durable delete, row GONE, no forgotten_facts write", async () => {
  const hatch = new Hatch(store, gate);

  const threadId = store.createThread();
  store.appendMessages(threadId, [{ role: "user", content: "live message one" }], "s1");
  store.appendMessages(threadId, [{ role: "assistant", content: "live message two" }], "s1");

  const THREAD_FACT = `thread:${threadId} has 2 live messages`;
  const factId = store.insertFact({
    fact: THREAD_FACT,
    canonical: normalizeFactText(THREAD_FACT),
    provenance: `thread:${threadId}`,
    scope: "cross-thread",
    expiry: null,
    confidence: 0.5,
    authored_by: "machine",
    topics: [],
  }, "thread-level-test");

  const beforeForget = store.readDistilledFacts(50);
  const threadFact = beforeForget.find((f) => f.provenance === `thread:${threadId}`);
  expect(threadFact).toBeDefined();

  hatch.forgetFact(threadFact!.fact, `thread:${threadId}`, { actor: "user", authored_by: "human" });

  const db = store.rawDb();
  expect(db.query("SELECT 1 FROM distilled_facts WHERE id = ?").get(factId)).toBeNull();
  expect(store.readDistilledFacts(50).some((f) => f.provenance === `thread:${threadId}`)).toBe(false);

  expect(store.readForgottenFacts().length).toBe(0);
});

test("WriteGate.forget(messageId) tombstones + scrubs but does NOT sweep facts (Ruling 2)", async () => {
  const hook = new ConsolidationHook(store);
  const dumbTail = new DumbTailProvider();
  registerDistiller(hook, store, dumbTail, new RuleBasedScanner());

  const threadId = store.createThread();
  const [mid] = store.appendMessages(threadId, [{ role: "user", content: "to be forgotten" }], "s1");
  await hook.dismiss([threadId]);

  expect(store.readDistilledFacts(50).some((f) => f.fact === "to be forgotten")).toBe(true);

  gate.forget(mid!, { actor: "user", authored_by: "human" });

  expect(store.readDistilledFacts(50).some((f) => f.fact === "to be forgotten")).toBe(true);
  const db = store.rawDb();
  const row = db.query("SELECT content FROM messages WHERE id = ?").get(mid!) as { content: string };
  expect(row.content).toBe(REDACTION_MARKER);
});

test("edit (WriteGate.edit) → distill → retrieve in new thread B reflects corrected content, not original", async () => {
  const hook = new ConsolidationHook(store);
  const dumbTail = new DumbTailProvider();
  registerDistiller(hook, store, dumbTail, new RuleBasedScanner());

  const threadA = store.createThread();
  const [mid] = store.appendMessages(threadA, [{ role: "user", content: "original fact for cross-thread" }], "sA");

  gate.edit(mid!, "corrected fact for cross-thread", { actor: "user", authored_by: "human" });

  await hook.dismiss([threadA]);

  const threadB = store.createThread();
  const slice = await dumbTail.retrieve(store, threadB);

  const contents = slice.messages.map((m) => m.content).join(" ");
  expect(contents).toContain("corrected fact for cross-thread");
  expect(contents).not.toContain("original fact for cross-thread");
});

test("Fix-1: WriteGate.forgetFact does NOT call tombstoneFact — never touches mutations regardless of factText (v2-04: durable delete)", () => {
  const factText = "some fact text";
  const provenance = "thread:test-prov";
  gate.forgetFact(factText, provenance, { actor: "user", authored_by: "human" });
  const db = store.rawDb();
  const mutCount = (db.query("SELECT COUNT(*) AS n FROM mutations").get() as { n: number }).n;
  expect(mutCount).toBe(0);
  expect(store.readForgottenFacts().length).toBe(0);
});

test("Fix-1: MemoryStore.tombstoneFact still throws if provenance is a UUID-shaped message id (store-level defensive assertion survives)", () => {
  const uuid = crypto.randomUUID();
  expect(() => store.tombstoneFact(uuid, { actor: "user", authored_by: "human" })).toThrow(
    /use forget\(\) to tombstone\+scrub a message/i,
  );
});

test("T1.3: view().distillationEvents has a row with facts_produced===0 for a fully-tombstoned thread", async () => {
  const hatch = new Hatch(store, gate);
  const hook = new ConsolidationHook(store);
  const dumbTail = new DumbTailProvider();
  registerDistiller(hook, store, dumbTail, new RuleBasedScanner());

  const threadId = store.createThread();
  const [mid] = store.appendMessages(threadId, [{ role: "user", content: "will be forgotten" }], "s1");
  gate.forget(mid!, { actor: "user", authored_by: "human" });

  await hook.dismiss([threadId]);

  const result = await hatch.view(threadId);

  expect(result.distillationEvents.length).toBeGreaterThan(0);
  const zeroRow = result.distillationEvents.find((e) => e.facts_produced === 0);
  expect(zeroRow).toBeDefined();
  expect(zeroRow!.trigger).toBe("distill");
});

test("Hatch.editFact: applies the new text, stamps authored_by='human', returns true", () => {
  const hatch = new Hatch(store, gate);
  const id = store.insertFact({
    fact: "colour blue", canonical: "colour blue", provenance: "thread:t",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [],
  }, "seed");

  const applied = hatch.editFact(id, "colour green", { actor: "user", authored_by: "human" });
  expect(applied).toBe(true);

  const row = store.rawDb().query("SELECT fact, authored_by FROM distilled_facts WHERE id = ?").get(id) as { fact: string; authored_by: string };
  expect(row.fact).toBe("colour green");
  expect(row.authored_by).toBe("human");
});

test("2B: Hatch.view returns memoryActionEvents populated from the store, thread-scoped", async () => {
  const hatch = new Hatch(store, gate);
  const threadId = store.createThread();
  const otherThreadId = store.createThread();

  store.recordMemoryActionEvent({ thread_id: threadId, action: "forget", outcome: "applied", fact_text: "fact X", actor: "agent" });
  store.recordMemoryActionEvent({ thread_id: otherThreadId, action: "remember", outcome: "applied", fact_text: "fact Y", actor: "agent" });

  const result = await hatch.view(threadId);
  expect(Array.isArray(result.memoryActionEvents)).toBe(true);
  expect(result.memoryActionEvents.length).toBe(1);
  expect(result.memoryActionEvents[0]!.fact_text).toBe("fact X");
  expect(result.memoryActionEvents[0]!.action).toBe("forget");
});

test("Hatch.view carries additive thread meta; a forgotten husk shows status 'forgotten'", async () => {
  const hatch = new Hatch(store, gate);
  const t = store.createThread();
  gate.appendTurn(t, [{ role: "user", content: "hi" }], "s1", { actor: "user", authored_by: "human" });
  const before = await hatch.view(t);
  expect(before.thread).toEqual({ thread_id: t, status: "active", last_active_at: expect.any(Number) });
  expect(before.thread!.status).toBe("active");
  expect(Array.isArray(before.distilledFacts)).toBe(true);
  seedForgottenHusk(store, t);
  const after = await hatch.view(t);
  expect(after.thread!.status).toBe("forgotten");
  expect(after.messages.every((m) => m.content === REDACTION_MARKER)).toBe(true);
});
