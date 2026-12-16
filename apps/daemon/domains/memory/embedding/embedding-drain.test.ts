import { test, expect, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore, type InsertFactInput } from "../store.js";
import { WriteGate } from "../write-gate.js";
import { RuleBasedScanner } from "../scanner/memory-scanner.js";
import { EmbeddingDrain } from "./embedding-drain.js";
import { FixtureEmbeddingProvider } from "./fixture-embedding-provider.js";
import type { EmbeddingProvider } from "./embedding-provider.js";

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "hybrid-03-drain-"));
  const store = new MemoryStore({ dataDir: dir });
  return { store, gate: new WriteGate(store, new RuleBasedScanner()), dir };
}

const CTX = { actor: "user", authored_by: "human" as const };

function baseFact(overrides: Partial<InsertFactInput> = {}): InsertFactInput {
  return {
    fact: "deploy is yeet.sh",
    canonical: "deploy is yeet.sh",
    provenance: "m-1",
    scope: "cross-thread",
    expiry: null,
    confidence: 1,
    authored_by: "machine",
    topics: [],
    ...overrides,
  };
}

/** A provider stub that never resolves — used to prove a null provider (or a
 *  null-returning embed()) never throws and leaves rows pending. */
function nullEmbedProvider(): EmbeddingProvider {
  return {
    id: "test-null",
    modelId: "test-null-model",
    dims: 4,
    embed: async () => null,
  };
}

/** Mimics local-wasm's all-or-nothing batch failure on a "poison" text: a batch CONTAINING
 *  the poison resolves null (as embed() does when session.run throws — simulating the ORT-error
 *  class at the provider seam, chunk-07 item 4); a singleton non-poison resolves its fixture
 *  vector; a singleton poison resolves null. This is the input the drain's per-text isolation
 *  must recover from. NOTE: the drain embeds the RAW fact/content text (DOC_PREFIX is applied
 *  inside local-wasm, not by the drain), so `poison` here is the raw stored text. */
function poisonBatchProvider(poison: string, modelId = "poison-fixture"): EmbeddingProvider {
  const fixture = new FixtureEmbeddingProvider({ modelId });
  return {
    id: "poison",
    modelId,
    dims: fixture.dims,
    embed: async (texts: string[]) => (texts.includes(poison) ? null : fixture.embed(texts)),
  };
}

// ── Lexical-only degrade ──────────────────────────────────────────────────────────────

test("a null provider: kick() and drain() are no-ops (no throw, 0 embedded); a fact stays pending", async () => {
  const { store } = fresh();
  store.insertFact(baseFact(), "dumb-tail");

  const drain = new EmbeddingDrain(store, null);
  expect(() => drain.kick()).not.toThrow();
  const result = await drain.drain();
  expect(result).toEqual({ factsEmbedded: 0, messagesEmbedded: 0 });

  expect(store.pendingFactEmbeddings("anything", 10).length).toBe(1);
  store.close();
});

test("a provider whose embed() returns null: drain() leaves rows pending, no throw", async () => {
  const { store } = fresh();
  const id = store.insertFact(baseFact(), "dumb-tail");
  const provider = nullEmbedProvider();

  const drain = new EmbeddingDrain(store, provider);
  const result = await expect(drain.drain()).resolves.toEqual({ factsEmbedded: 0, messagesEmbedded: 0 });
  void result;
  expect(store.pendingFactEmbeddings(provider.modelId, 10).map((r) => r.id)).toContain(id);
  store.close();
});

// ── Happy path ─────────────────────────────────────────────────────────────────────────

test("drain() embeds every pending fact and message in one pass", async () => {
  const { store, gate } = fresh();
  const t = store.createThread();
  gate.appendTurn(t, [
    { role: "user", content: "one" },
    { role: "user", content: "two" },
  ], "s1", CTX);
  store.insertFact(baseFact({ fact: "a", canonical: "a" }), "dumb-tail");
  store.insertFact(baseFact({ fact: "b", canonical: "b" }), "dumb-tail");
  store.insertFact(baseFact({ fact: "c", canonical: "c" }), "dumb-tail");

  const provider = new FixtureEmbeddingProvider();
  const drain = new EmbeddingDrain(store, provider);
  const result = await drain.drain();

  expect(result).toEqual({ factsEmbedded: 3, messagesEmbedded: 2 });
  expect(store.pendingFactEmbeddings(provider.modelId, 10)).toEqual([]);
  expect(store.pendingMessageEmbeddings(provider.modelId, 10)).toEqual([]);
  store.close();
});

// ── Poison-row isolation (chunk-07 item 2) ────────────────────────────────────────────
test("a poison text in a batch: that row is skipped, its siblings still embed (RED pre-fix: the leg aborted)", async () => {
  const { store } = fresh();
  store.insertFact(baseFact({ fact: "good-a", canonical: "good-a" }), "dumb-tail");
  const poisonId = store.insertFact(baseFact({ fact: "POISON", canonical: "POISON" }), "dumb-tail");
  store.insertFact(baseFact({ fact: "good-b", canonical: "good-b" }), "dumb-tail");

  const provider = poisonBatchProvider("POISON");
  const result = await new EmbeddingDrain(store, provider).drain();

  expect(result.factsEmbedded).toBe(2); // good-a + good-b embedded despite the poison sibling
  expect(store.pendingFactEmbeddings(provider.modelId, 10).map((r) => r.id)).toEqual([poisonId]);
  store.close();
});

// ── Non-starvation over a paged backlog (chunk-07 item 3) ─────────────────────────────
test("backlog with one poison row FIRST: every later row still drains and the pass terminates (the skipped-set avoids re-embedding the poison batch every page; termination holds because each page makes progress)", async () => {
  const { store } = fresh();
  const poisonId = store.insertFact(baseFact({ fact: "POISON", canonical: "POISON" }), "dumb-tail");
  const goodIds = ["g1", "g2", "g3", "g4"].map((f) => store.insertFact(baseFact({ fact: f, canonical: f }), "dumb-tail"));

  const provider = poisonBatchProvider("POISON");
  const drain = new EmbeddingDrain(store, provider, { batchSize: 2 }); // force multi-page paging

  const result = await drain.drain(); // MUST return — a wedge hangs → bun test timeout

  expect(result.factsEmbedded).toBe(4); // all four goods drained, poison at the front notwithstanding
  expect(store.pendingFactEmbeddings(provider.modelId, 10).map((r) => r.id)).toEqual([poisonId]);
  void goodIds;
  store.close();
});

// ── Scrub-mid-drain interleave (the headline test, spec [grill #1]) ───────────────────

test(
  "scrub-mid-drain interleave: a message scrubbed via WriteGate.forget between the drain's " +
    "scan and its upsert gets NO message_embeddings/message_fts row (RED without the store's " +
    "in-tx re-check)",
  async () => {
    const { store, gate } = fresh();
    const t = store.createThread();
    const [keepId, scrubId] = gate.appendTurn(
      t,
      [
        { role: "user", content: "keep me safe" },
        { role: "user", content: "scrub me please" },
      ],
      "s1",
      CTX,
    );

    let scrubbed = false;
    const provider = new FixtureEmbeddingProvider({
      onEmbed: () => {
        // Fires at the top of embed() — i.e. exactly between the drain's pending-scan
        // (which already read scrubId's content) and its upsert. Simulates the scrub
        // landing in that window. Only the FIRST call scrubs (facts run first in the
        // drain but this store has no facts, so the first embed() call is for messages).
        if (!scrubbed) {
          scrubbed = true;
          gate.forget(scrubId!, CTX, "race test");
        }
      },
    });

    const drain = new EmbeddingDrain(store, provider);
    await drain.drain();

    const db = store.rawDb();
    const scrubEmb = db.query("SELECT COUNT(*) AS n FROM message_embeddings WHERE message_id = ?").get(scrubId!) as { n: number };
    const scrubFts = db.query("SELECT COUNT(*) AS n FROM message_fts WHERE message_id = ?").get(scrubId!) as { n: number };
    expect(scrubEmb.n).toBe(0);
    expect(scrubFts.n).toBe(0);

    const keepEmb = db.query("SELECT COUNT(*) AS n FROM message_embeddings WHERE message_id = ?").get(keepId!) as { n: number };
    expect(keepEmb.n).toBe(1);
    store.close();
  },
);

// ── Restart-safety ("pending is a query") ───────────────────────────────────────────────

test("restart-safety: a fresh drain over the same store finishes what a killed-mid-batch drain left pending", async () => {
  const { store } = fresh();
  const t = store.createThread();
  const messages = Array.from({ length: 6 }, (_, i) => ({ role: "user" as const, content: `msg-${i}` }));
  const gate = new WriteGate(store, new RuleBasedScanner());
  gate.appendTurn(t, messages, "s1", CTX);

  const MODEL_ID = "restart-fixture";
  let embedCalls = 0;
  // Dies after its first batch: real fixture vectors once, then null forever after —
  // simulating a crash/kill mid-drain (the second+ batch never gets written).
  const dyingProvider: EmbeddingProvider = {
    id: "dying",
    modelId: MODEL_ID,
    dims: 8,
    embed: async (texts: string[]) => {
      embedCalls++;
      if (embedCalls > 1) return null;
      const real = new FixtureEmbeddingProvider({ modelId: MODEL_ID });
      return real.embed(texts);
    },
  };

  const killedDrain = new EmbeddingDrain(store, dyingProvider, { batchSize: 2 });
  await killedDrain.drain();
  const stillPendingAfterKill = store.pendingMessageEmbeddings(MODEL_ID, 100);
  expect(stillPendingAfterKill.length).toBeGreaterThan(0); // proves the kill actually left work behind

  // A FRESH EmbeddingDrain instance (simulating a daemon restart), same store, a normal
  // (non-dying) fixture provider under the SAME modelId — "pending" is re-derived purely
  // from the store's scan, with no persisted queue to have lost.
  const freshDrain = new EmbeddingDrain(store, new FixtureEmbeddingProvider({ modelId: MODEL_ID }));
  await freshDrain.drain();
  expect(store.pendingMessageEmbeddings(MODEL_ID, 100)).toEqual([]);
  store.close();
});

// ── kick() debounce ─────────────────────────────────────────────────────────────────────

test("kick() coalesces rapid calls into one debounced drain that eventually embeds pending work", async () => {
  const { store } = fresh();
  store.insertFact(baseFact(), "dumb-tail");
  const provider = new FixtureEmbeddingProvider();
  const drain = new EmbeddingDrain(store, provider, { debounceMs: 5 });

  const drainSpy = spyOn(drain, "drain");

  drain.kick();
  drain.kick();
  drain.kick();

  // Poll instead of a fixed sleep: a fixed 40ms window flaked under CI/parallel load.
  const deadline = Date.now() + 2000;
  while (store.pendingFactEmbeddings(provider.modelId, 10).length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(store.pendingFactEmbeddings(provider.modelId, 10)).toEqual([]);
  expect(drainSpy).toHaveBeenCalledTimes(1); // three kicks coalesced into ONE drain
  store.close();
});

// ── stop() — cancels a pending debounced kick (reviewer MINOR: drain teardown) ─────────

test("stop() cancels a pending debounced kick() before it fires — the scheduled drain never runs", async () => {
  const { store } = fresh();
  const id = store.insertFact(baseFact(), "dumb-tail");
  const provider = new FixtureEmbeddingProvider();
  const drain = new EmbeddingDrain(store, provider, { debounceMs: 10 });

  drain.kick();
  drain.stop();

  await new Promise((resolve) => setTimeout(resolve, 40));
  // The kicked drain never fired — the fact is still pending (stop() actually cancelled it,
  // not just "happened to not run yet").
  expect(store.pendingFactEmbeddings(provider.modelId, 10).map((r) => r.id)).toContain(id);
  store.close();
});

test("stop() is idempotent and safe: no-op when nothing is scheduled, safe on a null-provider drain, safe to call twice", () => {
  const { store } = fresh();

  const nullDrain = new EmbeddingDrain(store, null);
  expect(() => nullDrain.stop()).not.toThrow();
  expect(() => nullDrain.stop()).not.toThrow();

  const provider = new FixtureEmbeddingProvider();
  const idleDrain = new EmbeddingDrain(store, provider);
  expect(() => idleDrain.stop()).not.toThrow(); // nothing scheduled yet — still safe
  store.close();
});
