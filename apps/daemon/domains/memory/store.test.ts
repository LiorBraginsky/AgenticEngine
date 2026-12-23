import { test, expect, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { MemoryStore, CANDIDATE_TOP_K, ALL_FACTS_CAP, toFtsOrQuery, type DistilledFactRow } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { REDACTION_MARKER } from "./schema.js";
import { normalizeFactText } from "./providers/smart-distiller-provider.js";
import { ANCHOR, SAME_CANONICAL, DIFFERENT_CANONICAL_RESIDUAL, NEGATIVE_CONTROLS } from "../../../../test-setup/fixtures/rephrase-matrix.fixture.js";
import { encodeVector } from "./embedding/vector-codec.js";
import { HybridRanker } from "./embedding/hybrid-ranker.js";
import type { EmbeddingProvider } from "./embedding/embedding-provider.js";

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), "mf01-"));
  return { store: new MemoryStore({ dataDir: dir }), dir };
}

test("createThread + appendMessages persist to SQLite and the JSONL mirror", () => {
  const { store, dir } = freshStore();
  const t = store.createThread();
  store.appendMessages(t, [{ role: "user", content: "deploy script is yeet.sh" }], "sess-1");
  const tail = store.readThreadTail(t, 10);
  expect(tail).toEqual([{ role: "user", content: "deploy script is yeet.sh" }]);
  const mirror = join(dir, "threads", `${t}.jsonl`);
  expect(existsSync(mirror)).toBe(true);
  expect(readFileSync(mirror, "utf8")).toContain("yeet.sh");
  store.close();
});

test("appendMessages assigns monotonic turn_index across calls", () => {
  const { store } = freshStore();
  const t = store.createThread();
  store.appendMessages(t, [{ role: "user", content: "a" }], "s1");
  store.appendMessages(t, [{ role: "user", content: "b" }, { role: "assistant", content: "c" }], "s2");
  expect(store.readThreadTail(t, 10)).toEqual([
    { role: "user", content: "a" },
    { role: "user", content: "b" },
    { role: "assistant", content: "c" },
  ]);
  store.close();
});

test("readThreadTail respects the limit and returns the most recent N in order", () => {
  const { store } = freshStore();
  const t = store.createThread();
  for (let i = 0; i < 5; i++) store.appendMessages(t, [{ role: "user", content: `m${i}` }], "s");
  expect(store.readThreadTail(t, 2)).toEqual([
    { role: "user", content: "m3" },
    { role: "user", content: "m4" },
  ]);
  store.close();
});

test("readThreadMeta distinguishes a minted thread from an unknown id", () => {
  const { store } = freshStore();
  const t = store.createThread();
  expect(store.readThreadMeta(t)?.status).toBe("active");
  expect(store.readThreadMeta("nope")).toBeNull();
  store.close();
});

test("insertDistilledFacts + readDistilledFacts round-trips facts", () => {
  const { store } = freshStore();
  store.insertDistilledFacts(
    [{ fact: "deploy is yeet.sh", provenance: "m-1", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }],
    "dumb-tail",
  );
  const got = store.readDistilledFacts(10);
  expect(got.length).toBe(1);
  expect(got[0]!.fact).toBe("deploy is yeet.sh");
  expect(got[0]!.provenance).toBe("m-1");
  store.close();
});

test("dropAllDistilledFacts clears the entire projection table", () => {
  const { store } = freshStore();
  store.insertDistilledFacts([
    { fact: "a", provenance: "x", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    { fact: "b", provenance: "y", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "dumb-tail");
  store.dropAllDistilledFacts();
  expect(store.readDistilledFacts(10).length).toBe(0);
  store.close();
});

test("insertDistillationEvent records a row even with 0 facts (5b)", () => {
  const { store } = freshStore();
  const t = store.createThread();
  store.insertDistillationEvent(t, "dismiss", 0, "dumb-tail");
  const evs = store.readDistillationEvents(t);
  expect(evs.length).toBe(1);
  expect(evs[0]!.facts_produced).toBe(0);
  store.close();
});

test("readDistillationEvents returns rows for a thread ordered by created_at", () => {
  const { store } = freshStore();
  const t = store.createThread();
  store.insertDistillationEvent(t, "dismiss", 3, "dumb-tail");
  store.insertDistillationEvent(t, "dismiss", 5, "dumb-tail");
  const evs = store.readDistillationEvents(t);
  expect(evs.length).toBe(2);
  expect(evs[0]!.facts_produced).toBe(3);
  expect(evs[1]!.facts_produced).toBe(5);
  store.close();
});

test("readDistillationEvents includes created_at as a non-null integer timestamp", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const before = Date.now();
  store.insertDistillationEvent(t, "dismiss", 2, "v1");
  const after = Date.now();
  const evs = store.readDistillationEvents(t);
  expect(evs.length).toBe(1);
  expect(typeof evs[0]!.created_at).toBe("number");
  expect(evs[0]!.created_at).toBeGreaterThanOrEqual(before);
  expect(evs[0]!.created_at).toBeLessThanOrEqual(after);
  store.close();
});

test("readThreadMessagesForDistill returns ids and redacts tombstoned content", () => {
  const { store } = freshStore();
  const gate = new WriteGate(store, new RuleBasedScanner());
  const t = store.createThread();
  const [aliveId] = store.appendMessages(t, [{ role: "user", content: "alive message" }], "s1");
  const [deadId] = store.appendMessages(t, [{ role: "user", content: "secret to forget" }], "s2");
  gate.forget(deadId!, { actor: "user", authored_by: "human" });
  const rows = store.readThreadMessagesForDistill(t);
  expect(rows.length).toBe(2);
  const alive = rows.find((r) => r.id === aliveId);
  const dead = rows.find((r) => r.id === deadId);
  expect(alive!.content).toBe("alive message");
  expect(dead!.content).toBe(REDACTION_MARKER);
  store.close();
});

test("recordQuarantine + isMessageQuarantined round-trips a quarantine marker", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const [mid] = store.appendMessages(t, [{ role: "user", content: "x" }], "s1");
  expect(store.isMessageQuarantined(mid!)).toBe(false);
  store.recordQuarantine({ target_id: mid!, rule: "injection-directive" });
  expect(store.isMessageQuarantined(mid!)).toBe(true);
  expect(store.readQuarantineMarkers().length).toBe(1);
  store.close();
});

test("readThreadTail: a human correction wins over a later machine correction (5e precedence)", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const [mid] = store.appendMessages(t, [{ role: "user", content: "deploy is deploy.sh" }], "s1");
  const db = store.rawDb();
  db.query("INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(crypto.randomUUID(), mid!, "correction", "user", null, "deploy is yeet.sh", "human", Date.now());
  db.query("INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(crypto.randomUUID(), mid!, "correction", "agent", null, "deploy is robot.sh", "machine", Date.now() + 10);
  expect(store.readThreadTail(t, 10)).toEqual([{ role: "user", content: "deploy is yeet.sh" }]);
  store.close();
});

test("insertDistilledFacts refuses to drop a human-authored distilled fact on a machine rebuild (5e guard)", () => {
  const { store } = freshStore();
  store.rawDb().query("INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(crypto.randomUUID(), "human pinned fact", "m-h", "cross-thread", null, 1, "human", Date.now(), "manual");
  store.dropAllDistilledFacts();
  expect(store.readDistilledFacts(10).some((f) => f.fact === "human pinned fact")).toBe(true);
  store.close();
});

function seedLegacyThreadLocal(store: MemoryStore, fact: string, provenance: string): void {
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), fact, provenance, "thread-local", null, 1, "machine", Date.now(), "legacy");
}

test("readInjectableFacts: cross-thread facts are returned (DoD #2)", () => {
  const { store } = freshStore();
  const tA = store.createThread();
  const [midA] = store.appendMessages(tA, [{ role: "user", content: "cross msg" }], "s1");
  store.insertDistilledFacts(
    [{ fact: "cross-thread fact", provenance: midA!, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }],
    "dumb-tail",
  );
  expect(store.readInjectableFacts(10).some((f) => f.fact === "cross-thread fact")).toBe(true);
  store.close();
});

test("readInjectableFacts: global-scope facts are returned (DoD #2)", () => {
  const { store } = freshStore();
  const tA = store.createThread();
  const [midA] = store.appendMessages(tA, [{ role: "user", content: "global msg" }], "s1");
  store.insertDistilledFacts(
    [{ fact: "global note", provenance: midA!, scope: "global", expiry: null, confidence: 1, authored_by: "machine" }],
    "dumb-tail",
  );
  expect(store.readInjectableFacts(10).some((f) => f.fact === "global note")).toBe(true);
  store.close();
});

test("readInjectableFacts: a legacy thread-local row with message provenance from another thread is returned", () => {
  const { store } = freshStore();
  const tA = store.createThread();
  store.createThread();
  const [midA] = store.appendMessages(tA, [{ role: "user", content: "private" }], "s1");
  seedLegacyThreadLocal(store, "local-only fact", midA!);
  expect(store.readInjectableFacts(10).some((f) => f.fact === "local-only fact")).toBe(true);
  store.close();
});

test("readInjectableFacts: a legacy thread-local row with thread-level provenance ('thread:<id>') is returned", () => {
  const { store } = freshStore();
  const tA = store.createThread();
  seedLegacyThreadLocal(store, "thread-level local", `thread:${tA}`);
  expect(store.readInjectableFacts(10).some((f) => f.fact === "thread-level local")).toBe(true);
  store.close();
});

test("readInjectableFacts: NULL-scope fact is returned (defensive default)", () => {
  const { store } = freshStore();
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "null-scope fact", "m-null", null, null, 1, "machine", Date.now(), "dumb-tail");
  expect(store.readInjectableFacts(10).some((f) => f.fact === "null-scope fact")).toBe(true);
  store.close();
});

test("replaceProjection: drops machine facts, keeps human facts, inserts clean set and event rows atomically (5e)", () => {
  const { store } = freshStore();
  const t = store.createThread();

  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "old machine fact", "m-old", "cross-thread", null, 1, "machine", Date.now(), "v0");
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "human pinned", "thread:human", "cross-thread", null, 1, "human", Date.now(), "manual");

  const clean = [
    { fact: "new machine fact", provenance: "m-new", scope: "cross-thread" as const, expiry: null, confidence: 1, authored_by: "machine" as const },
  ];
  const events = [{ threadId: t, trigger: "reprojection", factsProduced: 1 }];

  store.replaceProjection(clean, "v1", events);

  const allFacts = store.readDistilledFacts(20);

  expect(allFacts.some((f) => f.fact === "old machine fact")).toBe(false);
  expect(allFacts.some((f) => f.fact === "human pinned")).toBe(true);
  expect(allFacts.some((f) => f.fact === "new machine fact")).toBe(true);
  const evs = store.readDistillationEvents(t);
  expect(evs.length).toBe(1);
  expect(evs[0]!.trigger).toBe("reprojection");
  expect(evs[0]!.facts_produced).toBe(1);
  expect(evs[0]!.distiller_version).toBe("v1");

  store.close();
});

test("replaceProjection: pre-existing human-authored fact is preserved after replace (5e human guard)", () => {
  const { store } = freshStore();
  const t = store.createThread();

  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "human fact stays", "thread:human2", "cross-thread", null, 1, "human", Date.now(), "manual");

  store.replaceProjection([], "v1", [{ threadId: t, trigger: "reprojection", factsProduced: 0 }]);

  const allFacts = store.readDistilledFacts(20);
  expect(allFacts.some((f) => f.fact === "human fact stays")).toBe(true);

  store.close();
});

test("readInjectableFacts: excludes a fact with expiry <= Date.now() (D7)", () => {
  const { store } = freshStore();

  const pastExpiry = Date.now() - 1000;
  const futureExpiry = Date.now() + 60_000;

  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "expired fact", "m-exp", "cross-thread", pastExpiry, 1, "machine", Date.now() - 2000, "v1");
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "live fact", "m-live", "cross-thread", futureExpiry, 1, "machine", Date.now(), "v1");
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "null expiry fact", "m-null-exp", "cross-thread", null, 1, "machine", Date.now(), "v1");

  const slice = store.readInjectableFacts(20);

  expect(slice.some((f) => f.fact === "expired fact")).toBe(false);
  expect(slice.some((f) => f.fact === "live fact")).toBe(true);
  expect(slice.some((f) => f.fact === "null expiry fact")).toBe(true);

  store.close();
});

test("readInjectableFacts: human-authored fact appears before machine fact in the slice (D6 ordering)", () => {
  const { store } = freshStore();
  const now = Date.now();

  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "machine fact", "m-mach", "cross-thread", null, 1, "machine", now + 100, "v1");
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "human fact", "thread:human3", "cross-thread", null, 1, "human", now, "manual");

  const slice = store.readInjectableFacts(20);

  const humanIdx = slice.findIndex((f) => f.fact === "human fact");
  const machineIdx = slice.findIndex((f) => f.fact === "machine fact");

  expect(humanIdx).toBeGreaterThanOrEqual(0);
  expect(machineIdx).toBeGreaterThanOrEqual(0);
  expect(humanIdx).toBeLessThan(machineIdx);

  store.close();
});

test("readInjectableFacts: the newest facts come first; facts of the same moment keep the order they were stored in", () => {
  const { store } = freshStore();
  const seed = (fact: string, derivedAt: number) => {
    const id = store.insertFact(
      { fact, canonical: fact, topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
      "test",
    );
    store.rawDb().query("UPDATE distilled_facts SET derived_at = ? WHERE id = ?").run(derivedAt, id);
  };
  seed("middle", 200);
  seed("same moment, stored first", 300);
  seed("same moment, stored second", 300);
  seed("oldest", 100);
  expect(store.readInjectableFacts(10).map((f) => f.fact)).toEqual(["same moment, stored first", "same moment, stored second", "middle", "oldest"]);
  expect(store.readInjectableFacts(2).map((f) => f.fact)).toEqual(["same moment, stored first", "same moment, stored second"]);
  store.close();
});

test("replaceProjection: readInjectableFacts LIMIT 20 returns the NEWEST facts in newest-first order (recency-inversion regression)", () => {
  const FACT_COUNT = 500;
  const SLICE_N = 20;
  const { store } = freshStore();
  const t = store.createThread();

  const facts = Array.from({ length: FACT_COUNT }, (_, i) => ({
    fact: `fact-${i}`,
    provenance: `thread:prov-${i}`,
    scope: "cross-thread" as const,
    expiry: null,
    confidence: 1,
    authored_by: "machine" as const,
  }));

  store.replaceProjection(facts, "test", [{ threadId: t, trigger: "reprojection", factsProduced: facts.length }]);

  const slice = store.readInjectableFacts(SLICE_N);

  expect(slice.length).toBe(SLICE_N);
  const sliceFacts = slice.map((r) => r.fact);
  for (let i = 0; i < SLICE_N; i++) {
    expect(sliceFacts).toContain(`fact-${i}`);
  }
  for (let i = SLICE_N; i < FACT_COUNT; i++) {
    expect(sliceFacts).not.toContain(`fact-${i}`);
  }
  const idx0 = sliceFacts.indexOf("fact-0");
  const idx19 = sliceFacts.indexOf("fact-19");
  expect(idx0).toBeGreaterThanOrEqual(0);
  expect(idx19).toBeGreaterThanOrEqual(0);
  expect(idx0).toBeLessThan(idx19);

  store.close();
});

test("recordForgottenFact inserts a row keyed on normalized text", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "Favourite Colour: Blue.", provenance: "m1,m2", actor: "user", reason: "hatch-forget", authored_by: "human" });
  expect(store.isForgottenNormalizedText(normalizeFactText("favourite colour: blue"))).toBe(true);
  store.close();
});

test("readForgottenFacts returns normalized + raw + provenance for the layers", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "X", provenance: "p", actor: "u", authored_by: "human" });
  const rows = store.readForgottenFacts();
  expect(rows[0]!.normalized_text).toBe(normalizeFactText("X"));
  expect(rows[0]!.raw_text).toBe("X");
  expect(rows[0]!.provenance).toBe("p");
  store.close();
});

test("clearForgottenByNormalizedText removes the un-forget row(s)", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "likes tea", provenance: "p", actor: "u", authored_by: "human" });
  const removed = store.clearForgottenByNormalizedText(normalizeFactText("likes tea"));
  expect(removed).toBeGreaterThan(0);
  expect(store.isForgottenNormalizedText(normalizeFactText("likes tea"))).toBe(false);
  store.close();
});

test("deleteMachineFactsByForget deletes by provenance OR normalized text, never a human row", () => {
  const { store } = freshStore();
  store.insertDistilledFacts([
    { fact: "fav colour: blue", provenance: "m1,m2", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "smart");
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "fav colour: blue", "different", "cross-thread", null, 1, "human", Date.now(), "manual");
  const n = store.deleteMachineFactsByForget("m1,m2", normalizeFactText("fav colour: blue"));
  expect(n).toBe(1);
  const rows = store.readDistilledFacts(50);
  expect(rows.some((r) => r.authored_by === "human")).toBe(true);
  store.close();
});

test("deleteMachineFactsByForget catches a comma-joined row by TEXT when provenance differs (no purge-miss)", () => {
  const { store } = freshStore();
  store.insertDistilledFacts([
    { fact: "User favourite colour is blue", provenance: "x,y,z", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
  ], "smart");
  const n = store.deleteMachineFactsByForget("m1", normalizeFactText("User favourite colour is blue"));
  expect(n).toBe(1);
  store.close();
});

test("hasHumanFactWithNormalizedText returns true only when a human fact matches", () => {
  const { store } = freshStore();
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "likes tea", "h-prov", "cross-thread", null, 1, "human", Date.now(), "manual");
  expect(store.hasHumanFactWithNormalizedText(normalizeFactText("likes tea"))).toBe(true);
  expect(store.hasHumanFactWithNormalizedText(normalizeFactText("no such fact"))).toBe(false);
  store.close();
});

test("R2: fresh store has forgotten_facts.canonical; recordForgottenFact round-trips it", () => {
  const { store } = freshStore();
  const cols = store.rawDb().query("PRAGMA table_info(forgotten_facts)").all() as { name: string }[];
  expect(cols.some((c) => c.name === "canonical")).toBe(true);
  store.recordForgottenFact({
    raw_text: "мій улюблений колір синій", canonical: "favorite color blue",
    provenance: "thread:x", actor: "agent", authored_by: "machine",
  });
  const row = store.rawDb().query("SELECT canonical FROM forgotten_facts").get() as { canonical: string | null };
  expect(row.canonical).toBe("favorite color blue");
  store.close();
});

test("R2: an existing pre-R2 store gains canonical on construction (PRAGMA-guarded, idempotent, no backfill)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hr02-legacy-"));
  const legacy = new Database(join(dir, "memory.sqlite"));
  legacy.exec(`CREATE TABLE forgotten_facts (
    id TEXT PRIMARY KEY, normalized_text TEXT NOT NULL, raw_text TEXT NOT NULL,
    provenance TEXT, actor TEXT, reason TEXT, authored_by TEXT NOT NULL, created_at INTEGER NOT NULL);`);
  legacy.query("INSERT INTO forgotten_facts (id, normalized_text, raw_text, provenance, actor, reason, authored_by, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(crypto.randomUUID(), normalizeFactText("legacy fact"), "legacy fact", "thread:x", "agent", null, "machine", Date.now());
  legacy.close();

  const store = new MemoryStore({ dataDir: dir });
  const cols = store.rawDb().query("PRAGMA table_info(forgotten_facts)").all() as { name: string }[];
  expect(cols.filter((c) => c.name === "canonical").length).toBe(1);
  const row = store.rawDb().query("SELECT canonical FROM forgotten_facts WHERE raw_text = 'legacy fact'").get() as { canonical: string | null };
  expect(row.canonical).toBeNull();
  store.close();

  const store2 = new MemoryStore({ dataDir: dir });
  const cols2 = store2.rawDb().query("PRAGMA table_info(forgotten_facts)").all() as { name: string }[];
  expect(cols2.filter((c) => c.name === "canonical").length).toBe(1);
  store2.close();
});

test("FIX1: isForgottenNormalizedText matches a connector-word rephrase (relaxed key)", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "favorite color is blue", provenance: "thread:x", actor: "agent", authored_by: "machine" });
  expect(store.isForgottenNormalizedText(normalizeFactText("favorite color is blue"))).toBe(true);
  expect(store.isForgottenNormalizedText(normalizeFactText("favorite color blue"))).toBe(true);
  expect(store.isForgottenNormalizedText(normalizeFactText("favorite food is pizza"))).toBe(false);
  store.close();
});

test("FIX1: hasHumanFactWithNormalizedText matches a connector-word rephrase (relaxed key)", () => {
  const { store } = freshStore();
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), "is a fan of jogging", "h-prov", "cross-thread", null, 1, "human", Date.now(), "manual");
  expect(store.hasHumanFactWithNormalizedText(normalizeFactText("fan of jogging"))).toBe(true);
  store.close();
});

test("FIX1: clearForgottenByNormalizedText removes a row via connector-word rephrase (relaxed key)", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "favorite color is blue", provenance: "p", actor: "u", authored_by: "human" });
  const removed = store.clearForgottenByNormalizedText(normalizeFactText("favorite color blue"));
  expect(removed).toBe(1);
  expect(store.isForgottenNormalizedText(normalizeFactText("favorite color is blue"))).toBe(false);
  store.close();
});

test("R2: canonical axis — every SAME_CANONICAL rephrase is forgotten-matched against a UK-display/EN-canonical row", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: ANCHOR.display, canonical: ANCHOR.canonical, provenance: "thread:x", actor: "agent", authored_by: "machine" });
  for (const c of SAME_CANONICAL) {
    expect(store.isForgottenNormalizedText(normalizeFactText(c.text), c.canonical)).toBe(true);
  }
  expect(store.isForgottenNormalizedText(normalizeFactText(DIFFERENT_CANONICAL_RESIDUAL.text), DIFFERENT_CANONICAL_RESIDUAL.canonical)).toBe(false);
  for (const n of NEGATIVE_CONTROLS) {
    expect(store.isForgottenNormalizedText(normalizeFactText(n.text), n.canonical)).toBe(false);
  }
  store.close();
});

test("R2: display axis byte-carried — EN display variants match with canonical OMITTED (display-only unchanged)", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "favorite color is blue", canonical: "favorite color blue", provenance: "thread:x", actor: "agent", authored_by: "machine" });
  for (const c of SAME_CANONICAL.filter((x) => x.axis === "display")) {
    expect(store.isForgottenNormalizedText(normalizeFactText(c.text))).toBe(true);
  }
  store.close();
});

test("R2: legacy NULL-canonical row matches display-only (honest, no over-reach) even when a canonical is passed", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: "favorite color is blue", provenance: "thread:x", actor: "agent", authored_by: "machine" });
  expect(store.isForgottenNormalizedText(normalizeFactText("мій улюблений колір синій"), "favorite color blue")).toBe(false);
  expect(store.isForgottenNormalizedText(normalizeFactText("favorite color blue"), "favorite color blue")).toBe(true);
  store.close();
});

test("R2: hasHumanFactWithNormalizedText matches a human fact via the CANONICAL axis (displays differ)", () => {
  const { store } = freshStore();
  const hid = crypto.randomUUID();
  store.rawDb().query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(hid, "мій улюблений колір синій", "human-pin", "cross-thread", null, 1, "human", Date.now(), "manual");
  store.rawDb().query("INSERT INTO fact_fts (fact_id, canonical, topic) VALUES (?, ?, ?)").run(hid, "favorite color blue", "");
  expect(store.hasHumanFactWithNormalizedText(normalizeFactText("favorite color is blue"), "favorite color blue")).toBe(true);
  store.close();
});

test("R2: clearForgottenByNormalizedText clears a cross-language row via the CANONICAL axis", () => {
  const { store } = freshStore();
  store.recordForgottenFact({ raw_text: ANCHOR.display, canonical: ANCHOR.canonical, provenance: "thread:x", actor: "agent", authored_by: "machine" });
  const removed = store.clearForgottenByNormalizedText(normalizeFactText("favorite color is blue"), "favorite color blue");
  expect(removed).toBe(1);
  expect(store.isForgottenNormalizedText(normalizeFactText(ANCHOR.display), ANCHOR.canonical)).toBe(false);
  store.close();
});

test("a legacy thread-local fact with comma-joined provenance is injected like any other fact", () => {
  const { store } = freshStore();
  const tOrigin = store.createThread();
  const [a] = store.appendMessages(tOrigin, [{ role: "user", content: "alpha" }], "s");
  const [b] = store.appendMessages(tOrigin, [{ role: "assistant", content: "beta" }], "s");
  seedLegacyThreadLocal(store, "thread-local agg", `${a},${b}`);
  store.createThread();
  expect(store.readInjectableFacts(20).some((f) => f.fact === "thread-local agg")).toBe(true);
  store.close();
});

test("isFactLive: cross-thread/global/null/legacy thread-local visible; expired hidden", () => {
  const { store } = freshStore();
  const now = Date.now();
  const row = (over: Partial<DistilledFactRow>): DistilledFactRow => ({
    id: "x",
    fact: "f",
    provenance: "thread:A",
    scope: "cross-thread",
    expiry: null,
    confidence: 1,
    authored_by: "machine",
    ...over,
  });
  expect(store.isFactLive(row({ scope: "cross-thread", expiry: null }), now)).toBe(true);
  expect(store.isFactLive(row({ scope: "global", expiry: null }), now)).toBe(true);
  expect(store.isFactLive(row({ scope: null as unknown as string, expiry: null }), now)).toBe(true);
  expect(store.isFactLive(row({ scope: "cross-thread", expiry: now - 1 }), now)).toBe(false);
  expect(store.isFactLive(row({ scope: "cross-thread", expiry: now }), now)).toBe(false);
  expect(store.isFactLive(row({ scope: "cross-thread", expiry: now + 1 }), now)).toBe(true);
  expect(store.isFactLive(row({ scope: "thread-local", provenance: "thread:A", expiry: null }), now)).toBe(true);
  expect(store.isFactLive(row({ scope: "thread-local", expiry: now - 1 }), now)).toBe(false);
  store.close();
});

test("v2-02 schema: new tables/index/trigger created additively on a fresh store", () => {
  const { store, dir } = freshStore();
  const db = store.rawDb();
  const fts = db.query("SELECT name FROM sqlite_master WHERE name = 'fact_fts'").get();
  expect(fts).not.toBeNull();
  const topics = db.query("SELECT name FROM sqlite_master WHERE name = 'fact_topics'").get();
  expect(topics).not.toBeNull();
  const trig = db.query("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_distilled_facts_ad'").get();
  expect(trig).not.toBeNull();
  const dstate = db.query("SELECT name FROM sqlite_master WHERE name = 'thread_distill_state'").get();
  expect(dstate).not.toBeNull();
  const rfacts = db.query("SELECT name FROM sqlite_master WHERE name = 'replaced_facts'").get();
  expect(rfacts).not.toBeNull();
  store.close();

  const reopened = new MemoryStore({ dataDir: dir });
  expect(reopened.rawDb().query("SELECT name FROM sqlite_master WHERE name='fact_fts'").get()).not.toBeNull();
  reopened.close();
});

test("v2-02 insertFact returns a stable id and writes fact_fts + fact_topics", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "User's name is Lior", canonical: "user name lior", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine",
    topics: ["about-user", "relationships"],
  }, "smart-v2");
  expect(typeof id).toBe("string");
  const db = store.rawDb();
  const df = db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string };
  expect(df.fact).toBe("User's name is Lior");
  const fts = db.query("SELECT canonical FROM fact_fts WHERE fact_id = ?").get(id) as { canonical: string };
  expect(fts.canonical).toBe("user name lior");
  const tags = db.query("SELECT topic FROM fact_topics WHERE fact_id = ? ORDER BY topic").all(id) as { topic: string }[];
  expect(tags.map((t) => t.topic)).toEqual(["about-user", "relationships"]);
  store.close();
});

test("v2-02 updateFactById REPLACEs the row in place (same id), refreshes fact_fts, and records the replaced text", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "User has 3 siblings", canonical: "user 3 siblings", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["about-user"],
  }, "smart-v2");
  store.updateFactById(id, {
    fact: "User has 2 siblings", canonical: "user 2 siblings", confidence: 1, topics: ["about-user", "family"],
  }, { actor: "machine", reason: "contradiction" }, "smart-v2");
  const db = store.rawDb();
  const df = db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string };
  expect(df.fact).toBe("User has 2 siblings");
  const fts = db.query("SELECT canonical FROM fact_fts WHERE fact_id = ?").all(id) as { canonical: string }[];
  expect(fts.length).toBe(1);
  expect(fts[0]!.canonical).toBe("user 2 siblings");
  const tags = (db.query("SELECT topic FROM fact_topics WHERE fact_id = ? ORDER BY topic").all(id) as { topic: string }[]).map((t) => t.topic);
  expect(tags).toEqual(["about-user", "family"]);
  const replaced = store.readReplacedFacts(id);
  expect(replaced.some((r) => r.replaced_text === "User has 3 siblings")).toBe(true);
  store.close();
});

test("D4 (memory-fix-pass): updateFactById WITH provenance sets it on the row", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "eyes are green", canonical: "eyes are green", provenance: "thread:A",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [],
  }, "smart-v2");
  store.updateFactById(id, {
    fact: "eyes are blue", canonical: "eyes are blue", confidence: 1, topics: [], provenance: "thread:B",
  }, { actor: "machine", reason: "replace" }, "smart-v2");
  expect(store.readFactById(id)!.provenance).toBe("thread:B");
  store.close();
});

test("D4 (memory-fix-pass): updateFactById WITHOUT provenance leaves the prior value unchanged", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "eyes are green", canonical: "eyes are green", provenance: "thread:A",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [],
  }, "smart-v2");
  store.updateFactById(id, {
    fact: "eyes are blue", canonical: "eyes are blue", confidence: 1, topics: [],
  }, { actor: "machine", reason: "replace" }, "smart-v2");
  expect(store.readFactById(id)!.provenance).toBe("thread:A");
  store.close();
});

test("v2-02 recordReplacedFact standalone records text without an update", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "keep", canonical: "keep", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["x"],
  }, "smart-v2");
  store.recordReplacedFact(id, "older text", { actor: "machine", reason: "audit" });
  expect(store.readReplacedFacts(id).some((r) => r.replaced_text === "older text")).toBe(true);
  store.close();
});

test("v2-02 appendToFactById appends until the cap, then refuses (returns false past APPEND_LIST_CAP)", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "User likes: tea", canonical: "user likes tea", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["preferences"],
  }, "smart-v2");
  for (let i = 1; i < 8; i++) {
    expect(store.appendToFactById(id, `item${i}`, `user likes item${i}`)).toBe(true);
  }
  expect(store.appendToFactById(id, "overflow", "user likes overflow")).toBe(false);
  store.close();
});

test("v2-02 deleteFactById removes the row and (via trigger) its fact_fts + fact_topics rows", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "ephemeral", canonical: "ephemeral", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["x", "y"],
  }, "smart-v2");
  expect(store.deleteFactById(id)).toBe(true);
  const db = store.rawDb();
  expect(db.query("SELECT 1 FROM distilled_facts WHERE id = ?").get(id)).toBeNull();
  expect(db.query("SELECT 1 FROM fact_fts WHERE fact_id = ?").get(id)).toBeNull();
  expect(db.query("SELECT 1 FROM fact_topics WHERE fact_id = ?").get(id)).toBeNull();
  store.close();
});

test("v2-02 fetchCandidates surfaces a contradicting fact carrying a DIFFERENT topic tag (tags WIDEN, never filter)", () => {
  const { store } = freshStore();
  store.insertFact({
    fact: "User has 3 siblings", canonical: "user has 3 siblings family", provenance: "thread:t1",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["about-user"],
  }, "smart-v2");
  store.insertFact({
    fact: "User has 2 siblings", canonical: "user has 2 siblings family", provenance: "thread:t2",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["relationships"],
  }, "smart-v2");
  for (let i = 0; i < ALL_FACTS_CAP; i++) {
    store.insertFact({
      fact: `unrelated note ${i}`, canonical: `unrelated note ${i}`, provenance: "thread:t3",
      scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["about-user"],
    }, "smart-v2");
  }
  const candidates = store.fetchCandidates("user has siblings family");
  const facts = candidates.map((c) => c.fact);
  expect(facts).toContain("User has 3 siblings");
  expect(facts).toContain("User has 2 siblings");
  const a = candidates.find((c) => c.fact === "User has 3 siblings")!;
  expect(typeof a.id).toBe("string");
  expect(a.topics).toEqual(["about-user"]);
  store.close();
});

test("v2-02 fetchCandidates below-cap (≤ALL_FACTS_CAP) returns ALL facts", () => {
  const { store } = freshStore();
  for (let i = 0; i < 15; i++) {
    store.insertFact({
      fact: `fact ${i} about deployment`, canonical: `fact ${i} about deployment`, provenance: "thread:t1",
      scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["projects"],
    }, "smart-v2");
  }
  const candidates = store.fetchCandidates("deployment: the (script)?");
  expect(candidates.length).toBe(15);
  expect(candidates.length).toBeLessThanOrEqual(ALL_FACTS_CAP);
  store.close();
});

test("v2-09 fetchCandidates above-cap (>ALL_FACTS_CAP) falls back to BM25 LIMIT CANDIDATE_TOP_K and tolerates punctuation", () => {
  const { store } = freshStore();
  for (let i = 0; i < ALL_FACTS_CAP + 5; i++) {
    store.insertFact({
      fact: `fact ${i} about deployment`, canonical: `fact ${i} about deployment`, provenance: "thread:t1",
      scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["projects"],
    }, "smart-v2");
  }
  const candidates = store.fetchCandidates("deployment: the (script)?");
  expect(candidates.length).toBeLessThanOrEqual(CANDIDATE_TOP_K);
  expect(candidates.length).toBeGreaterThan(0);
  store.close();
});

test("v2-09 fetchCandidates returns the FULL fact set below the cap — a cross-language fact is ALWAYS a candidate (BM25 would have dropped it)", () => {
  const { store } = freshStore();
  store.insertFact(
    { fact: "Люблю синій колір", canonical: "favourite colour is blue", topics: ["colour-prefs"], provenance: "thread:a", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "test",
  );
  store.insertFact(
    { fact: "Мене звати Ліор", canonical: "name is lior", topics: ["identity"], provenance: "thread:a", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "test",
  );
  const candidates = store.fetchCandidates("[user|m1] Тепер мій улюблений колір — зелений");
  expect(candidates.some((c) => c.fact.includes("синій"))).toBe(true);
  expect(candidates.length).toBe(2);
  store.close();
});

test("hybrid-04: readFactVectors/readMessageVectors now carry the corpus rowid (tie-break source)", () => {
  const { store } = freshStore();
  const id = store.insertFact({ fact: "a", canonical: "a", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  store.upsertFactEmbedding(id, "m1", 4, encodeVector(new Float32Array([1, 0, 0, 0])));
  const rows = store.readFactVectors("m1");
  expect(rows.length).toBe(1);
  expect(typeof rows[0]!.rowid).toBe("number");
  store.close();
});

test("hybrid-04: mixed-model warn is throttled to once per store per table", () => {
  const { store } = freshStore();
  const a = store.insertFact({ fact: "a", canonical: "a", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  const b = store.insertFact({ fact: "b", canonical: "b", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  store.upsertFactEmbedding(a, "m1", 4, encodeVector(new Float32Array([1, 0, 0, 0])));
  store.upsertFactEmbedding(b, "other", 4, encodeVector(new Float32Array([0, 1, 0, 0])));
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  store.readFactVectors("m1");
  store.readFactVectors("m1");
  store.readFactVectors("m1");
  expect(warnSpy).toHaveBeenCalledTimes(1);
  warnSpy.mockRestore();
  store.close();
});

test("hybrid-04: searchFactsFts returns ranked ids+rowid with a total tie-break", () => {
  const { store } = freshStore();
  const id = store.insertFact({ fact: "мій улюблений колір синій", canonical: "favorite color blue", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  const hits = store.searchFactsFts(toFtsOrQuery("favorite color blue"), 20);
  expect(hits.some((h) => h.id === id)).toBe(true);
  expect(typeof hits[0]!.rowid).toBe("number");
  store.close();
});

test("hybrid-04 MINOR-A3: searchMessagesFts returns ranked ids+rowid with a total tie-break (archive leg, CI coverage)", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const [mid] = store.appendMessages(t, [{ role: "user", content: "my favorite color is blue" }], "s1");
  const hits = store.searchMessagesFts(toFtsOrQuery("favorite color blue"), 20);
  expect(hits.some((h) => h.id === mid)).toBe(true);
  expect(typeof hits[0]!.rowid).toBe("number");
  store.close();
});

test("hybrid-04: fetchCandidatesRanked below-cap delegates to the sync all-facts path (byte-identical)", async () => {
  const { store } = freshStore();
  const id = store.insertFact({ fact: "user name is lior", canonical: "user name lior", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  const ranked = await store.fetchCandidatesRanked("anything");
  const sync = store.fetchCandidates("anything");
  expect(ranked.map((c) => c.id)).toEqual(sync.map((c) => c.id));
  expect(ranked.some((c) => c.id === id)).toBe(true);
  store.close();
});

test("hybrid-04: above-cap fetchCandidatesRanked surfaces the cross-language canonical (RED on BM25-only)", async () => {
  const { store } = freshStore();
  const MODEL = "scripted-v1", DIMS = 4;
  const blue = store.insertFact({ fact: "мій улюблений колір синій", canonical: "favorite color blue", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  store.upsertFactEmbedding(blue, MODEL, DIMS, encodeVector(new Float32Array([1, 0, 0, 0])));
  for (let i = 0; i < 50; i++) {
    const id = store.insertFact({ fact: `filler fact ${i}`, canonical: `filler ${i}`, topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
    store.upsertFactEmbedding(id, MODEL, DIMS, encodeVector(new Float32Array([0, i % 2 ? 1 : -1, 0, 0])));
  }
  const query = "Тепер мій улюблений колір зелений";

  const bm25Only = await store.fetchCandidatesRanked(query);
  expect(bm25Only.some((c) => c.id === blue)).toBe(false);

  const scripted: EmbeddingProvider = { id: "s", modelId: MODEL, dims: DIMS, async embed(texts) { return texts.map(() => new Float32Array([0.99, 0.01, 0, 0])); } };
  store.setFactRanker(new HybridRanker(store, scripted, { legKFacts: 20, rrfK: 60 }));
  const hybrid = await store.fetchCandidatesRanked(query);
  expect(hybrid.some((c) => c.id === blue)).toBe(true);
  store.close();
});

function assertDerivedInSync(store: MemoryStore): void {
  const db = store.rawDb();
  const dfCount = (db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;
  const ftsCount = (db.query("SELECT COUNT(*) AS n FROM fact_fts").get() as { n: number }).n;
  expect(ftsCount).toBe(dfCount);
  const orphans = (db.query(
    "SELECT COUNT(*) AS n FROM fact_topics WHERE fact_id NOT IN (SELECT id FROM distilled_facts)",
  ).get() as { n: number }).n;
  expect(orphans).toBe(0);
}

function seedTwoFacts(store: MemoryStore): { a: string; b: string } {
  const a = store.insertFact({ fact: "fact A", canonical: "fact a", provenance: "thread:tA",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["x"] }, "smart-v2");
  const b = store.insertFact({ fact: "fact B", canonical: "fact b", provenance: "thread:tB",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["y", "z"] }, "smart-v2");
  return { a, b };
}

test("v2-02 SYNC GATE: deleteFactById keeps fact_fts == distilled_facts, no orphan topics", () => {
  const { store } = freshStore();
  const { a } = seedTwoFacts(store);
  store.deleteFactById(a);
  assertDerivedInSync(store);
  store.close();
});

test("v2-02 SYNC GATE: dropAllDistilledFacts (migration wipe) keeps derived tables in sync", () => {
  const { store } = freshStore();
  seedTwoFacts(store);
  store.dropAllDistilledFacts();
  assertDerivedInSync(store);
  store.close();
});

test("v2-02 SYNC GATE: deleteMachineFactsByForget keeps derived tables in sync", () => {
  const { store } = freshStore();
  const { a } = seedTwoFacts(store);
  store.deleteMachineFactsByForget("thread:tA", "no-text-match");
  assertDerivedInSync(store);
  expect(store.rawDb().query("SELECT 1 FROM distilled_facts WHERE id = ?").get(a)).toBeNull();
  store.close();
});

test("v2-02 SYNC GATE: updateFactById REPLACE leaves exactly one fact_fts row (no desync)", () => {
  const { store } = freshStore();
  const { a } = seedTwoFacts(store);
  store.updateFactById(a, { fact: "fact A2", canonical: "fact a2", confidence: 1, topics: ["x", "w"] },
    { actor: "machine", reason: "test" }, "smart-v2");
  assertDerivedInSync(store);
  store.close();
});

test("v2-02 mutation marker: appendMessages bumps marker; bumpThreadMarker also bumps", () => {
  const { store } = freshStore();
  const t = store.createThread();
  expect(store.readThreadMarker(t)).toBe(0);
  store.appendMessages(t, [{ role: "user", content: "hi" }], "s1");
  expect(store.readThreadMarker(t)).toBe(1);
  store.appendMessages(t, [{ role: "user", content: "again" }], "s2");
  expect(store.readThreadMarker(t)).toBe(2);
  store.bumpThreadMarker(t);
  expect(store.readThreadMarker(t)).toBe(3);
  store.close();
});

test("v2-02 distilled_through: advanceDistilledThrough records the marker the distiller covered", () => {
  const { store } = freshStore();
  const t = store.createThread();
  store.appendMessages(t, [{ role: "user", content: "hi" }], "s1");
  store.advanceDistilledThrough(t, store.readThreadMarker(t));
  const state = store.readThreadDistillState(t);
  expect(state.marker).toBe(1);
  expect(state.distilled_through).toBe(1);
  store.close();
});

test("v2-02 write-gate integration: edit bumps the thread marker", () => {
  const { store } = freshStore();
  const gate = new WriteGate(store, new RuleBasedScanner());
  const t = store.createThread();
  const [mid] = store.appendMessages(t, [{ role: "user", content: "original" }], "s1");
  const markerAfterAppend = store.readThreadMarker(t);
  gate.edit(mid!, "revised content", { actor: "user", authored_by: "human" });
  expect(store.readThreadMarker(t)).toBe(markerAfterAppend + 1);
  store.close();
});

test("v2-02 write-gate integration: forget bumps the thread marker", () => {
  const { store } = freshStore();
  const gate = new WriteGate(store, new RuleBasedScanner());
  const t = store.createThread();
  const [mid] = store.appendMessages(t, [{ role: "user", content: "to forget" }], "s1");
  const markerAfterAppend = store.readThreadMarker(t);
  gate.forget(mid!, { actor: "user", authored_by: "human" });
  expect(store.readThreadMarker(t)).toBe(markerAfterAppend + 1);
  store.close();
});

test("v2-05: rebuildDerivedForHumanFacts indexes a human fact that has no derived rows", () => {
  const { store } = freshStore();
  const db = store.rawDb();
  db.query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES ('h1','User pins: name is Lior','thread:t','cross-thread',NULL,1,'human',1,'pre-v2')",
  ).run();
  expect((db.query("SELECT COUNT(*) AS n FROM fact_fts").get() as { n: number }).n).toBe(0);
  const n = store.rebuildDerivedForHumanFacts();
  expect(n).toBe(1);
  const dfCount = (db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;
  const ftsCount = (db.query("SELECT COUNT(*) AS n FROM fact_fts").get() as { n: number }).n;
  expect(ftsCount).toBe(dfCount);
  expect(store.fetchCandidates("lior").some((c) => c.id === "h1")).toBe(true);
  store.close();
});

test("v2-05: rebuildDerivedForHumanFacts is idempotent (no duplicate derived rows on re-run)", () => {
  const { store } = freshStore();
  const db = store.rawDb();
  db.query(
    "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES ('h1','name is Lior',NULL,'cross-thread',NULL,1,'human',1,'pre-v2')",
  ).run();
  store.rebuildDerivedForHumanFacts();
  store.rebuildDerivedForHumanFacts();
  expect((db.query("SELECT COUNT(*) AS n FROM fact_fts WHERE fact_id='h1'").get() as { n: number }).n).toBe(1);
  store.close();
});

test("v2-05: ensureDistilledThroughTurnColumn adds the column to a pre-v2-03 shaped table, then no-ops", () => {
  const dir = mkdtempSync(join(tmpdir(), "mf-prev203-"));
  const raw = new Database(join(dir, "memory.sqlite"));
  raw.exec("CREATE TABLE thread_distill_state (thread_id TEXT PRIMARY KEY, marker INTEGER NOT NULL DEFAULT 0, distilled_through INTEGER NOT NULL DEFAULT 0);");
  raw.query("INSERT INTO thread_distill_state (thread_id, marker, distilled_through) VALUES ('t', 3, 2)").run();
  raw.close();
  const store = new MemoryStore({ dataDir: dir });
  expect(store.ensureDistilledThroughTurnColumn()).toBe(true);
  expect(store.ensureDistilledThroughTurnColumn()).toBe(false);
  const row = store.rawDb().query("SELECT distilled_through_turn FROM thread_distill_state WHERE thread_id='t'").get() as { distilled_through_turn: number };
  expect(row.distilled_through_turn).toBe(-1);
  store.close();
});

test("v2-06: readDistilledFacts returns rows with a non-empty uuid id (DistilledFactRow.id)", () => {
  const { store } = freshStore();
  store.insertDistilledFacts(
    [{ fact: "has an id", provenance: "p1", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }],
    "dumb-tail",
  );
  const rows = store.readDistilledFacts(10);
  expect(rows.length).toBe(1);
  expect(typeof rows[0]!.id).toBe("string");
  expect(rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  store.close();
});

test("v2-06: readInjectableFacts returns rows with a non-empty uuid id", () => {
  const { store } = freshStore();
  const t = store.createThread();
  store.insertDistilledFacts(
    [{ fact: "thread scoped id", provenance: `thread:${t}`, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }],
    "dumb-tail",
  );
  const rows = store.readInjectableFacts(10);
  expect(rows.length).toBe(1);
  expect(typeof rows[0]!.id).toBe("string");
  expect(rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  store.close();
});

test("v2-08 refined-B: factExistsByDedupKey matches case/whitespace/punct (base) AND connector variants, never different facts", () => {
  const { store } = freshStore();
  store.insertFact(
    { fact: "Favorite color blue.", canonical: "Favorite Color Blue.", topics: [], provenance: "thread:x", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "test",
  );
  expect(store.factExistsByDedupKey("  favorite color blue  ")).toBe(true);
  expect(store.factExistsByDedupKey("favorite color is blue")).toBe(true);
  expect(store.factExistsByDedupKey("favorite color is not blue")).toBe(false);
  expect(store.factExistsByDedupKey("favorite color red")).toBe(false);
  store.close();
});

test("editFactById: updates text + stamps authored_by='human' + records prior text + refreshes canonical", () => {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "fe-store-")) });
  const id = store.insertFact({
    fact: "favourite colour blue", canonical: "favourite colour blue",
    provenance: "thread:seed", scope: "cross-thread", expiry: null,
    confidence: 1, authored_by: "machine", topics: ["#preferences"],
  }, "seed");

  const ok = store.editFactById(id, "favourite colour green", { actor: "user", reason: "hatch-fact-edit" });
  expect(ok).toBe(true);

  const row = store.rawDb().query("SELECT fact, authored_by FROM distilled_facts WHERE id = ?").get(id) as { fact: string; authored_by: string };
  expect(row.fact).toBe("favourite colour green");
  expect(row.authored_by).toBe("human");
  const replaced = store.readReplacedFacts(id);
  expect(replaced.length).toBe(1);
  expect(replaced[0]!.replaced_text).toBe("favourite colour blue");
  const fts = store.rawDb().query("SELECT canonical FROM fact_fts WHERE fact_id = ?").get(id) as { canonical: string };
  expect(fts.canonical).toBe(normalizeFactText("favourite colour green"));
  store.close();
});
test("editFactById: unknown id → false, no throw", () => {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "fe-store2-")) });
  expect(store.editFactById(crypto.randomUUID(), "x", { actor: "user" })).toBe(false);
  store.close();
});

test("recordMemoryActionEvent + readMemoryActionEvents: round-trip, thread-scoped, insert order (created_at ASC)", () => {
  const { store } = freshStore();
  const t1 = store.createThread();
  const t2 = store.createThread();

  store.recordMemoryActionEvent({ thread_id: t1, action: "forget", outcome: "applied", fact_text: "fact A", actor: "agent" });
  store.recordMemoryActionEvent({ thread_id: t1, action: "remember", outcome: "applied", fact_text: "fact B", actor: "agent" });
  store.recordMemoryActionEvent({ thread_id: t2, action: "forget", outcome: "refused-not_in_view", fact_text: "fact C", actor: "agent" });

  const t1Events = store.readMemoryActionEvents(t1);
  expect(t1Events.length).toBe(2);
  expect(t1Events[0]!.fact_text).toBe("fact A");
  expect(t1Events[0]!.action).toBe("forget");
  expect(t1Events[0]!.outcome).toBe("applied");
  expect(t1Events[0]!.actor).toBe("agent");
  expect(t1Events[1]!.fact_text).toBe("fact B");

  const t2Events = store.readMemoryActionEvents(t2);
  expect(t2Events.length).toBe(1);
  expect(t2Events[0]!.outcome).toBe("refused-not_in_view");

  store.close();
});

test("readFactById: returns the row for a known id, null for unknown", () => {
  const { store } = freshStore();
  const id = store.insertFact({
    fact: "favourite colour blue", canonical: "favourite colour blue", provenance: "thread:t",
    scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [],
  }, "seed");
  const row = store.readFactById(id);
  expect(row).not.toBeNull();
  expect(row!.fact).toBe("favourite colour blue");
  expect(row!.authored_by).toBe("machine");
  expect(store.readFactById(crypto.randomUUID())).toBeNull();
  store.close();
});

test("FIX3: readForgottenFacts(limit) returns at most `limit` rows; unbounded call is unaffected", () => {
  const { store } = freshStore();
  for (let i = 0; i < 15; i++) {
    store.recordForgottenFact({ raw_text: `forgotten-${i}`, provenance: "thread:x", actor: "agent", authored_by: "machine" });
  }
  expect(store.readForgottenFacts().length).toBe(15);
  expect(store.readForgottenFacts(10).length).toBe(10);
  store.close();
});

test("FIX7: readMemoryActionEvents breaks same-created_at ties by insertion order (rowid)", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const now = Date.now();
  const db = store.rawDb();
  const insert = db.query(
    "INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run(crypto.randomUUID(), t, "forget", "applied", "first", "agent", now);
  insert.run(crypto.randomUUID(), t, "remember", "applied", "second", "agent", now);
  insert.run(crypto.randomUUID(), t, "reassert", "applied", "third", "agent", now);

  const events = store.readMemoryActionEvents(t);
  expect(events.map((e) => e.fact_text)).toEqual(["first", "second", "third"]);
  store.close();
});

test("R3: readForgottenFacts breaks same-created_at ties by insertion order (rowid DESC)", () => {
  const { store } = freshStore();
  const db = store.rawDb();
  const now = Date.now();
  const insert = db.query(
    "INSERT INTO forgotten_facts (id, normalized_text, raw_text, provenance, actor, reason, authored_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run(crypto.randomUUID(), "first", "first", "thread:x", "agent", null, "machine", now);
  insert.run(crypto.randomUUID(), "second", "second", "thread:x", "agent", null, "machine", now);
  insert.run(crypto.randomUUID(), "third", "third", "thread:x", "agent", null, "machine", now);

  const rows = store.readForgottenFacts(2);
  expect(rows.map((r) => r.raw_text)).toEqual(["third", "second"]);
  store.close();
});

test("hybrid-05: readArchiveMessagesByIds honors the correction COALESCE + tombstone flag", () => {
  const { store } = freshStore();
  const t = store.createThread();
  const [a, b] = store.appendMessages(t, [
    { role: "user", content: "original A" },
    { role: "assistant", content: "reply B" },
  ], "sess");
  const rows = store.readArchiveMessagesByIds([a!, b!]);
  expect(rows.find((r) => r.id === a)?.content).toBe("original A");
  expect(rows.find((r) => r.id === b)?.role).toBe("assistant");
  expect(rows.every((r) => r.tombstoned === false)).toBe(true);
  expect(store.readArchiveMessagesByIds([])).toEqual([]);

  store.rawDb().query(
    "INSERT INTO mutations (id, target_message_id, kind, actor, replacement_content, authored_by, created_at) VALUES (?, ?, 'correction', 'user', ?, 'human', ?)",
  ).run(crypto.randomUUID(), b!, "corrected B", 1);
  new WriteGate(store, new RuleBasedScanner()).forget(a!, { actor: "user", authored_by: "human" });
  const after = store.readArchiveMessagesByIds([a!, b!]);
  expect(after.find((r) => r.id === a)).toMatchObject({ content: REDACTION_MARKER, tombstoned: true });
  expect(after.find((r) => r.id === b)).toMatchObject({ content: "corrected B", tombstoned: false });
  store.close();
});

test("fetchCandidates above the cap takes a text with a double quote in it", () => {
  const { store } = freshStore();
  const seed = (fact: string) => store.insertFact(
    { fact, canonical: fact, topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "test",
  );
  const monitor = seed("owns a 27 inch monitor");
  for (let i = 0; i < ALL_FACTS_CAP; i++) seed(`unrelated note number ${i}x`);
  expect(store.fetchCandidates('a 27" monitor').map((c) => c.id)).toEqual([monitor]);
  store.close();
});

test("factExistsByDedupKey finds a fact by its canonical alone and by its display text alone, never by a negation of either", () => {
  const { store } = freshStore();
  store.insertFact(
    { fact: "Улюблений напій чай", canonical: "favorite drink is tea", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "test",
  );
  expect(store.factExistsByDedupKey("Favorite drink tea.")).toBe(true);
  expect(store.factExistsByDedupKey("улюблений напій чай")).toBe(true);
  expect(store.factExistsByDedupKey("favorite drink is not tea")).toBe(false);
  expect(store.factExistsByDedupKey("улюблений напій не чай")).toBe(false);
  store.close();
});

const correctedReads: [string, (store: MemoryStore, thread: string, ids: string[]) => { id: string; content: string }[]][] = [
  ["readThreadArchive", (store, thread) => store.readThreadArchive(thread)],
  ["readArchiveMessagesByIds", (store, _thread, ids) => store.readArchiveMessagesByIds(ids)],
  ["readThreadMessagesForDistill", (store, thread) => store.readThreadMessagesForDistill(thread)],
  ["readNewTailSince", (store, thread) => store.readNewTailSince(thread, -1)],
];
for (const [name, read] of correctedReads) {
  test(`${name}: the human correction wins over a later machine one, and a forgotten message shows no words`, () => {
    const { store } = freshStore();
    const t = store.createThread();
    const ids = store.appendMessages(t, [{ role: "user", content: "deploy is deploy.sh" }, { role: "user", content: "words to forget" }], "s1");
    const mutate = store.rawDb().query("INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?,?,?,?,NULL,?,?,?)");
    mutate.run(crypto.randomUUID(), ids[0]!, "correction", "user", "deploy is yeet.sh", "human", 1);
    mutate.run(crypto.randomUUID(), ids[0]!, "correction", "agent", "deploy is robot.sh", "machine", 2);
    mutate.run(crypto.randomUUID(), ids[1]!, "tombstone", "user", null, "human", 3);
    const byId = new Map(read(store, t, ids).map((r) => [r.id, r.content]));
    expect(ids.map((id) => byId.get(id))).toEqual(["deploy is yeet.sh", REDACTION_MARKER]);
    store.close();
  });
}

test("advancing the turn watermark on a store without its column does nothing and does not throw", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-turn-column-"));
  const raw = new Database(join(dir, "memory.sqlite"));
  raw.exec("CREATE TABLE thread_distill_state (thread_id TEXT PRIMARY KEY, marker INTEGER NOT NULL DEFAULT 0, distilled_through INTEGER NOT NULL DEFAULT 0);");
  raw.query("INSERT INTO thread_distill_state (thread_id, marker, distilled_through) VALUES ('t', 3, 2)").run();
  raw.close();
  const store = new MemoryStore({ dataDir: dir });
  expect(() => store.advanceDistilledThroughTurn("t", 7)).not.toThrow();
  expect(store.readThreadDistillState("t")).toEqual({ marker: 3, distilled_through: 2, distilled_through_turn: -1 });
  store.close();
});

test("a fact and its search row are written together: when the search row cannot be written, the fact does not change", () => {
  const { store } = freshStore();
  const db = store.rawDb();
  db.run("DROP TABLE fact_fts");
  db.run("CREATE TABLE fact_fts (fact_id TEXT, canonical TEXT CHECK (canonical NOT LIKE '%blocked%'), topic TEXT)");
  const machine = { provenance: "thread:t1", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: ["about-user"] } as const;
  const insert = (fact: string) => store.insertFact({ ...machine, topics: [...machine.topics], fact, canonical: fact }, "v");
  const id = insert("likes tea");
  const snapshot = () => ["distilled_facts", "fact_fts", "fact_topics", "replaced_facts"].map((table) => db.query(`SELECT * FROM ${table}`).all());
  const before = snapshot();

  const writes: Record<string, () => unknown> = {
    insert: () => insert("blocked insert"),
    update: () => store.updateFactById(id, { fact: "blocked update", canonical: "blocked update", confidence: 1, topics: [] }, { actor: "machine" }, "v"),
    edit: () => store.editFactById(id, "blocked edit", { actor: "human" }),
    append: () => store.appendToFactById(id, "blocked append", "blocked append"),
  };
  for (const [name, write] of Object.entries(writes)) {
    expect(write, name).toThrow("CHECK constraint failed");
    expect(snapshot(), name).toEqual(before);
  }
  store.close();
});

test("a fact and its topics are written together: when a topic cannot be written, nothing of the fact changes", () => {
  const { store } = freshStore();
  const db = store.rawDb();
  db.run("CREATE TRIGGER block_topic BEFORE INSERT ON fact_topics WHEN new.topic = 'blocked' BEGIN SELECT RAISE(ABORT, 'topic blocked'); END");
  const insert = (fact: string, topics: string[]) =>
    store.insertFact({ fact, canonical: fact, provenance: "thread:t1", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics }, "v");
  const id = insert("likes tea", ["about-user"]);
  const snapshot = () => ["distilled_facts", "fact_fts", "fact_topics", "replaced_facts"].map((table) => db.query(`SELECT * FROM ${table}`).all());
  const before = snapshot();

  const writes: Record<string, () => unknown> = {
    insert: () => insert("likes coffee", ["drinks", "blocked"]),
    update: () => store.updateFactById(id, { fact: "likes coffee", canonical: "likes coffee", confidence: 1, topics: ["drinks", "blocked"] }, { actor: "machine" }, "v"),
  };
  for (const [name, write] of Object.entries(writes)) {
    expect(write, name).toThrow("topic blocked");
    expect(snapshot(), name).toEqual(before);
  }
  store.close();
});
