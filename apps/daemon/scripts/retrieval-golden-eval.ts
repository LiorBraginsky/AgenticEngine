import { buildEmbeddingProvider, EmbeddingDrain, HybridRanker, MemoryStore } from "../domains/memory/index.js";
import { ALL_POSITIVES, NEGATIVES, CROSS_LANGUAGE } from "./retrieval-golden.fixture.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CANDIDATE_TOP_K = 10;
const SEARCH_CAP = 8;

const EXPECTED_RED_MISS_KLASSES = new Set([
  "demo3-change", "rephrase-uk-exact", "rephrase-uk-connector", "rephrase-uk-reworded",
  "rephrase-uk-word-order", "xl-es", "xl-de",
]);

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "hr04-golden-"));
  const store = new MemoryStore({ dataDir });
  const provider = buildEmbeddingProvider({ dataDir });
  if (!provider) {
    console.error("no embedding provider — set EMBEDDING_PROVIDER=local-wasm");
    process.exit(1);
  }

  const factByCanonical = new Map<string, string>();
  for (const p of ALL_POSITIVES) {
    if (factByCanonical.has(p.canonical)) continue;
    const id = store.insertFact({ fact: p.seedDisplay, canonical: p.canonical, topics: [], provenance: "thread:g", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
    factByCanonical.set(p.canonical, id);
  }
  const negativeIds = new Set<string>();
  for (const n of NEGATIVES) {
    const id = store.insertFact({ fact: n.seedDisplay, canonical: n.canonical, topics: [], provenance: "thread:g", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
    negativeIds.add(id);
  }
  const totalFacts = (): number => (store.rawDb().query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;
  let filler = 0;
  while (totalFacts() <= 50 && filler < 80) {
    store.insertFact({ fact: `unrelated filler statement number ${filler}`, canonical: `filler ${filler}`, topics: [], provenance: "thread:g", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine" }, "seed");
    filler++;
  }

  const messageIdByKlass = new Map<string, string>();
  for (const c of CROSS_LANGUAGE) {
    const t = store.createThread();
    const [mid] = store.appendMessages(t, [{ role: "user", content: c.seedDisplay }], "s");
    messageIdByKlass.set(c.klass, mid!);
  }

  await provider.warmup?.();
  const drain = new EmbeddingDrain(store, provider);
  const counts = await drain.drain();
  console.log(`[golden] seeded, embedded facts=${counts.factsEmbedded} messages=${counts.messagesEmbedded}`);

  const red = new HybridRanker(store, null);
  const green = new HybridRanker(store, provider);

  let redPass = 0, greenPass = 0, redMissViolations = 0;
  for (const p of ALL_POSITIVES) {
    const rHits = await red.searchFacts(p.query, CANDIDATE_TOP_K);
    const gHits = await green.searchFacts(p.query, CANDIDATE_TOP_K);
    const id = factByCanonical.get(p.canonical)!;
    const rIn = rHits.some((h) => h.id === id);
    const gIn = gHits.some((h) => h.id === id);
    if (rIn) redPass++; if (gIn) greenPass++;
    if (EXPECTED_RED_MISS_KLASSES.has(p.klass) && rIn) redMissViolations++;
    console.log(`[distiller-leg] ${p.klass.padEnd(24)} RED(bm25)=${rIn ? "HIT " : "MISS"} GREEN(hybrid)=${gIn ? "HIT" : "MISS"}  "${p.query}"`);
  }
  console.log(`[golden] mechanism-isolating RED-miss check: ${redMissViolations === 0 ? "ALL MISS ✓" : `${redMissViolations} unexpectedly HIT ✗`} (${[...EXPECTED_RED_MISS_KLASSES].join(", ")})`);

  const negQuery = NEGATIVES[0]?.query ?? "favorite color blue";
  const negGHits = await green.searchFacts(negQuery, CANDIDATE_TOP_K);
  const negTop3 = negGHits.slice(0, 3).map((h) => h.id);
  const negViolations = negTop3.filter((id) => negativeIds.has(id)).length;
  console.log(`[negative-controls] top-3 for "${negQuery}": violations=${negViolations}/${negativeIds.size}`);
  if (negViolations > 0) {
    console.log(`[negative-controls] top-5 fused detail: ${JSON.stringify(negGHits.slice(0, 5))}`);
  }

  console.log(`\n[golden] distiller leg: RED ${redPass}/${ALL_POSITIVES.length} · GREEN ${greenPass}/${ALL_POSITIVES.length} within top-${CANDIDATE_TOP_K}`);

  let archiveRedPass = 0, archiveGreenPass = 0;
  for (const c of CROSS_LANGUAGE) {
    const mid = messageIdByKlass.get(c.klass)!;
    const rHits = await red.searchArchive(c.query, SEARCH_CAP);
    const gHits = await green.searchArchive(c.query, SEARCH_CAP);
    const rIn = rHits.some((h) => h.id === mid);
    const gIn = gHits.some((h) => h.id === mid);
    if (rIn) archiveRedPass++; if (gIn) archiveGreenPass++;
    console.log(`[archive-leg]   ${c.klass.padEnd(24)} RED(bm25)=${rIn ? "HIT " : "MISS"} GREEN(hybrid)=${gIn ? "HIT" : "MISS"}  "${c.query}"`);
  }
  console.log(`[golden] archive leg:   RED ${archiveRedPass}/${CROSS_LANGUAGE.length} · GREEN ${archiveGreenPass}/${CROSS_LANGUAGE.length} within top-${SEARCH_CAP}`);

  const barMet = greenPass === ALL_POSITIVES.length && redMissViolations === 0 && negViolations === 0;
  const archiveBarMet = archiveGreenPass === CROSS_LANGUAGE.length;
  console.log(`[golden] ACCEPTANCE BAR ${barMet && archiveBarMet ? "MET ✓" : "NOT MET ✗"} (green=${greenPass}/${ALL_POSITIVES.length}, red=${redPass}/${ALL_POSITIVES.length}, redMissViolations=${redMissViolations}, negViolations=${negViolations}, archiveGreen=${archiveGreenPass}/${CROSS_LANGUAGE.length})`);
  store.close();
  process.exit(barMet && archiveBarMet ? 0 : 1);
}
if (import.meta.main) void main();
