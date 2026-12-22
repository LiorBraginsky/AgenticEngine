import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "./store.js";
import { WriteGate } from "./write-gate.js";
import { Hatch } from "./hatch.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { ConsolidationHook } from "./consolidation-hook.js";
import { registerDistiller } from "./distiller-registration.js";
import type { MemoryProvider } from "./memory-provider.js";

test("human-edited fact survives re-distill: not overwritten, not duplicated; forget still works", async () => {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "fe-redistill-")) });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const hatch = new Hatch(store, gate);
  const hook = new ConsolidationHook(store);
  const scanner = new RuleBasedScanner();

  const factId = store.insertFact({
    fact: "favourite colour blue", canonical: "favourite colour blue",
    provenance: "thread:seed", scope: "cross-thread", expiry: null,
    confidence: 1, authored_by: "machine", topics: ["#preferences"],
  }, "seed");

  expect(hatch.editFact(factId, "favourite colour green", { actor: "user", authored_by: "human" }, "hatch-fact-edit")).toBe(true);

  const t = store.createThread();
  store.appendMessages(t, [{ role: "user", content: "my favourite colour is green" }], "s1");
  const provider: MemoryProvider = {
    id: "fact-edit-redistill",
    distill: async (s, threadId) => ({
      threadId,
      ops: [{
        op: "replace",
        fact: "favourite colour green",
        canonical: "favourite colour green",
        topics: ["#preferences"],
        targetOrdinal: 1,
        expectedTargetText: "favourite colour green",
      }],
      candidateIds: [factId],
      distilledThroughMarker: s.readThreadMarker(threadId),
      distilledThroughTurn: s.maxTurnIndex(threadId),
    }),
    retrieve: async () => ({ messages: [], injectedFactIds: [] }),
  };
  registerDistiller(hook, store, provider, scanner);
  await hook.dismiss([t]);

  const row = store.rawDb().query("SELECT id, fact, authored_by FROM distilled_facts WHERE id = ?").get(factId) as { id: string; fact: string; authored_by: string };
  expect(row.fact).toBe("favourite colour green");
  expect(row.authored_by).toBe("human");
  const colour = store.rawDb().query("SELECT id FROM distilled_facts WHERE fact LIKE '%colour%'").all() as { id: string }[];
  expect(colour.length).toBe(1);
  const replaced = store.readReplacedFacts(factId);
  expect(replaced.length).toBe(1);
  expect(replaced[0]!.replaced_text).toBe("favourite colour blue");

  hatch.forgetFactById(factId, { actor: "user", authored_by: "human" });
  expect(store.rawDb().query("SELECT id FROM distilled_facts WHERE id = ?").get(factId)).toBeNull();

  store.close();
});
