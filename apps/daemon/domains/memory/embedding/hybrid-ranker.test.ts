import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../store.js";
import { encodeVector } from "./vector-codec.js";
import { HybridRanker } from "./hybrid-ranker.js";
import type { EmbeddingProvider } from "./embedding-provider.js";

const MODEL = "scripted-v1";
const DIMS = 4;
function fresh() { return new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "hr04-rank-")) }); }
function seedFact(store: MemoryStore, fact: string, canonical: string, vec: number[]): string {
  const id = store.insertFact({ fact, canonical, topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
  store.upsertFactEmbedding(id, MODEL, DIMS, encodeVector(new Float32Array(vec)));
  return id;
}
function seedMessage(store: MemoryStore, content: string, vec: number[]): string {
  const t = store.createThread();
  const [id] = store.appendMessages(t, [{ role: "user", content }], "s1");
  store.upsertMessageEmbedding(id!, MODEL, DIMS, encodeVector(new Float32Array(vec)));
  return id!;
}
function scripted(map: Record<string, number[]>): EmbeddingProvider {
  return {
    id: "scripted", modelId: MODEL, dims: DIMS,
    async embed(texts) { return texts.map((t) => new Float32Array(map[t] ?? [0, 0, 0, 0])); },
  };
}

test("UNION: a fact found ONLY by the cosine leg (no lexical overlap) still ranks (D-V4b)", async () => {
  const store = fresh();
  const blue = seedFact(store, "мій улюблений колір синій", "favorite color blue", [1, 0, 0, 0]);
  seedFact(store, "user enjoys hiking", "user enjoys hiking", [0, 1, 0, 0]);
  const ranker = new HybridRanker(store, scripted({ "колір зелений": [0.99, 0.01, 0, 0] }), { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("колір зелений", 10);
  const hit = hits.find((h) => h.id === blue);
  expect(hit).toBeDefined();
  expect(hit!.legHits.cosine).not.toBeNull();
  expect(hit!.legHits.bm25).toBeNull();
  store.close();
});

test("UNION: a fact found ONLY by the BM25 leg (orthogonal vector) still ranks", async () => {
  const store = fresh();
  const lexOnly = seedFact(store, "deploys the script nightly", "deploy script nightly", [0, 0, 1, 0]);
  const ranker = new HybridRanker(store, scripted({ "deploy script": [1, 0, 0, 0] }), { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("deploy script", 10);
  const hit = hits.find((h) => h.id === lexOnly);
  expect(hit).toBeDefined();
  expect(hit!.legHits.bm25).not.toBeNull();
  store.close();
});

test("RRF: a fact ranked #1 in BOTH legs scores 2/(60+1); tie-break is rowid DESC", async () => {
  const store = fresh();
  const a = seedFact(store, "alpha fact one", "alpha", [1, 0, 0, 0]);
  const b = seedFact(store, "alpha fact two", "alpha", [1, 0, 0, 0]);
  const ranker = new HybridRanker(store, scripted({ "alpha": [1, 0, 0, 0] }), { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("alpha", 10);
  const first = hits.find((h) => h.legHits.bm25 === 1);
  expect(first?.legHits).toEqual({ bm25: 1, cosine: 1 });
  expect(first?.score).toBeCloseTo(2 / 61, 10);
  const ids = hits.map((h) => h.id);
  expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
  store.close();
});

test("RRF: mirrored leg ranks produce a TRUE fused-score tie; tie-break is rowid DESC (D4b/D6c-flake invariant, reviewer MINOR-2)", async () => {
  const store = fresh();
  const a = seedFact(store, "alpha bravo doc one", "alpha bravo", [0, 1, 0, 0]);
  const b = seedFact(store, "alpha only doc two", "alpha", [1, 0, 0, 0]);
  const ranker = new HybridRanker(store, scripted({ "alpha bravo": [1, 0, 0, 0] }), { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("alpha bravo", 10);
  const hitA = hits.find((h) => h.id === a)!;
  const hitB = hits.find((h) => h.id === b)!;
  expect(hitA.legHits.bm25).toBe(1);
  expect(hitB.legHits.bm25).toBe(2);
  expect(hitA.legHits.cosine).toBe(2);
  expect(hitB.legHits.cosine).toBe(1);
  expect(hitA.score).toBeCloseTo(hitB.score, 10);
  const ids = hits.map((h) => h.id);
  expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
  store.close();
});

test("degrade: provider null ⇒ cosine leg empty ⇒ BM25 still ranks (lexical-only, no throw)", async () => {
  const store = fresh();
  const id = seedFact(store, "favorite color blue", "favorite color blue", [1, 0, 0, 0]);
  const ranker = new HybridRanker(store, null, { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("favorite color blue", 10);
  expect(hits.some((h) => h.id === id && h.legHits.cosine === null && h.legHits.bm25 !== null)).toBe(true);
  store.close();
});

test("degrade: provider.embed returns null ⇒ same lexical-only path (no throw)", async () => {
  const store = fresh();
  const id = seedFact(store, "favorite color blue", "favorite color blue", [1, 0, 0, 0]);
  const nullProvider: EmbeddingProvider = { id: "n", modelId: MODEL, dims: DIMS, async embed() { return null; } };
  const ranker = new HybridRanker(store, nullProvider, { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("favorite color blue", 10);
  expect(hits.some((h) => h.id === id)).toBe(true);
  store.close();
});

test("mixed-model rows are excluded from the cosine leg (never compare across spaces)", async () => {
  const store = fresh();
  const id = seedFact(store, "мій улюблений колір синій", "favorite color blue", [1, 0, 0, 0]);
  const other = store.insertFact(
    { fact: "unrelated other-model fact", canonical: "unrelated other model fact", topics: [], provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" },
    "seed",
  );
  store.upsertFactEmbedding(other, "other-model", DIMS, encodeVector(new Float32Array([0.99, 0.01, 0, 0])));
  const ranker = new HybridRanker(store, scripted({ "колір": [0.99, 0.01, 0, 0] }), { legKFacts: 20, rrfK: 60 });
  const hits = await ranker.searchFacts("колір", 10);
  expect(hits.some((h) => h.id === id)).toBe(true);
  expect(hits.some((h) => h.id === other)).toBe(false);
  store.close();
});

test("archive UNION: a message found ONLY by the cosine leg (no lexical overlap) still ranks (D-V4b)", async () => {
  const store = fresh();
  const blue = seedMessage(store, "мій улюблений колір синій", [1, 0, 0, 0]);
  seedMessage(store, "user enjoys hiking", [0, 1, 0, 0]);
  const query = "I love the color blue the most";
  const ranker = new HybridRanker(store, scripted({ [query]: [0.99, 0.01, 0, 0] }), { legKArchive: 50, rrfK: 60 });
  const hits = await ranker.searchArchive(query, 10);
  const hit = hits.find((h) => h.id === blue);
  expect(hit).toBeDefined();
  expect(hit!.legHits.cosine).not.toBeNull();
  expect(hit!.legHits.bm25).toBeNull();
  store.close();
});

test("archive UNION: a message found ONLY by the BM25 leg (orthogonal vector) still ranks", async () => {
  const store = fresh();
  const lexOnly = seedMessage(store, "deploys the script nightly", [0, 0, 1, 0]);
  const ranker = new HybridRanker(store, scripted({ "deploy script": [1, 0, 0, 0] }), { legKArchive: 50, rrfK: 60 });
  const hits = await ranker.searchArchive("deploy script", 10);
  const hit = hits.find((h) => h.id === lexOnly);
  expect(hit).toBeDefined();
  expect(hit!.legHits.bm25).not.toBeNull();
  store.close();
});

test("archive degrade: provider null ⇒ cosine leg empty ⇒ BM25 still ranks (lexical-only, no throw)", async () => {
  const store = fresh();
  const id = seedMessage(store, "favorite color blue", [1, 0, 0, 0]);
  const ranker = new HybridRanker(store, null, { legKArchive: 50, rrfK: 60 });
  const hits = await ranker.searchArchive("favorite color blue", 10);
  expect(hits.some((h) => h.id === id && h.legHits.cosine === null && h.legHits.bm25 !== null)).toBe(true);
  store.close();
});

test("archive degrade: provider.embed returns null ⇒ same lexical-only path (no throw)", async () => {
  const store = fresh();
  const id = seedMessage(store, "favorite color blue", [1, 0, 0, 0]);
  const nullProvider: EmbeddingProvider = { id: "n", modelId: MODEL, dims: DIMS, async embed() { return null; } };
  const ranker = new HybridRanker(store, nullProvider, { legKArchive: 50, rrfK: 60 });
  const hits = await ranker.searchArchive("favorite color blue", 10);
  expect(hits.some((h) => h.id === id)).toBe(true);
  store.close();
});
