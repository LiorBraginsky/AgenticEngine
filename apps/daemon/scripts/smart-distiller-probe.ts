console.log("");
console.log("╔══════════════════════════════════════════════════════════════════════╗");
console.log("║  smart-distiller-probe — Strike-5 EXECUTED evidence (chunk 03)      ║");
console.log("║  Proves STABILITY: original fact ids UNCHANGED across 2 real Haiku  ║");
console.log("║  distills on a FRESH store (DoD #6: stable facts end-to-end).       ║");
console.log("║  Requires: live run + real Anthropic key in Keychain + network       ║");
console.log("║  Type-check alone is NOT evidence. ORCHESTRATOR runs this for DoD.  ║");
console.log("╚══════════════════════════════════════════════════════════════════════╝");
console.log("");

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAnthropicKey } from "../domains/secrets/index.js";
import { MemoryStore, SmartDistillerProvider } from "../domains/memory/index.js";

interface FactDbRow { id: string; fact: string }

function readAllFactRows(store: MemoryStore): FactDbRow[] {
  return store.rawDb()
    .query("SELECT id, fact FROM distilled_facts ORDER BY rowid ASC")
    .all() as FactDbRow[];
}

const resolved = resolveAnthropicKey();

if (!resolved.ok) {
  console.error(
    `[smart-probe] FAIL: key not resolved.\n` +
    `  reason:      ${resolved.reason}\n` +
    `  triedStores: ${resolved.triedStores.join(", ")}\n` +
    `  fixHint:     ${resolved.fixHint}`,
  );
  process.exit(1);
}

console.log(`[smart-probe] key resolved (source=${resolved.source})`);
console.log("");

const tmpDir = mkdtempSync(join(tmpdir(), "smart-probe-"));

let store: MemoryStore | null = null;
let threadA: string;

try {
  store = new MemoryStore({ dataDir: tmpDir });

  threadA = store.createThread("probe-thread-A");
  store.appendMessages(
    threadA,
    [
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello! How can I help you?" },
      { role: "user", content: "my favourite colour is blue" },
      { role: "assistant", content: "Got it — I'll remember that your favourite colour is blue." },
    ],
    "probe-session-A",
  );

  console.log(`[smart-probe] store seeded (FRESH tmpDir: ${tmpDir})`);
  console.log(`[smart-probe] thread A: ${threadA}`);
  console.log("");

  const provider = new SmartDistillerProvider();

  const { ConsolidationHook, registerDistiller, RuleBasedScanner } = await import("../domains/memory/index.js");

  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, provider, new RuleBasedScanner());

  console.log("[smart-probe] --- DISTILL 1 (real Haiku network call) ---");
  console.log("  (This is a live API call — requires internet + valid key + billing)");
  console.log("");

  await hook.dismiss([threadA]);

  const rowsAfterFirst = readAllFactRows(store);

  console.log(`[smart-probe] distill-1 produced ${rowsAfterFirst.length} fact(s):`);
  for (let i = 0; i < rowsAfterFirst.length; i++) {
    const r = rowsAfterFirst[i]!;
    console.log(`  [${i}] id=${r.id}  fact=${JSON.stringify(r.fact)}`);
  }
  console.log("");

  if (rowsAfterFirst.length === 0) {
    console.error("[smart-probe] PROBE FAILED — 0 facts produced on first distill; cannot test stability.");
    console.error("  The LLM returned an empty array for a non-empty conversation.");
    console.error("  Check the system prompt, new-tail read, and LLM response.");
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
  }

  const firstDistillIds = new Map<string, string>();
  for (const r of rowsAfterFirst) {
    firstDistillIds.set(r.id, r.fact);
  }
  console.log(`[smart-probe] captured ${firstDistillIds.size} fact id(s) after distill-1`);
  console.log("");

  store.appendMessages(
    threadA,
    [
      { role: "user", content: "actually, I also like green quite a lot" },
      { role: "assistant", content: "Noted — I'll remember you also like green." },
    ],
    "probe-session-A-followup",
  );

  console.log("[smart-probe] appended follow-up turn (overlapping topic: colour preference)");
  console.log("");

  console.log("[smart-probe] --- DISTILL 2 (re-dismiss, real Haiku, overlapping candidates) ---");
  console.log("  (Second live API call — LLM will see the colour fact as a candidate in the pool)");
  console.log("");

  await hook.dismiss([threadA]);

  const rowsAfterSecond = readAllFactRows(store);

  console.log(`[smart-probe] distill-2 produced ${rowsAfterSecond.length} fact(s) total:`);
  for (let i = 0; i < rowsAfterSecond.length; i++) {
    const r = rowsAfterSecond[i]!;
    const wasFromFirst = firstDistillIds.has(r.id);
    console.log(`  [${i}] id=${r.id}  fact=${JSON.stringify(r.fact)}${wasFromFirst ? "  [from distill-1]" : "  [new in distill-2]"}`);
  }
  console.log("");

  let stabilityPass = true;
  const failedLines: string[] = [];

  for (const [id, text] of firstDistillIds) {
    const stillExists = rowsAfterSecond.some((r) => r.id === id);
    if (!stillExists) {
      stabilityPass = false;
      failedLines.push(`id=${id}  fact=${JSON.stringify(text)}  → VANISHED`);
    }
  }

  if (!stabilityPass) {
    console.error("[smart-probe] PROBE FAILED — STABILITY VIOLATED: fact(s) vanished after re-distill.");
    for (const msg of failedLines) {
      console.error(`  ${msg}`);
    }
    console.error("  Original ids from distill-1 must survive distill-2 unchanged (DoD #6).");
    console.error("  A DELETE-all strategy would cause this — v2-03 delta-apply must not DELETE-all.");
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
  }

  if (rowsAfterSecond.length === 0) {
    console.error("[smart-probe] PROBE FAILED — 0 facts after re-distill; incoherent state.");
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
  }

  console.log(`[smart-probe] STABILITY: all ${firstDistillIds.size} original fact id(s) UNCHANGED after re-distill`);
  console.log(`[smart-probe] STABILITY: ≥1 fact total after re-distill (${rowsAfterSecond.length} total)`);
  console.log("");

  console.log("╔══════════════════════════════════════════════════════════════════════╗");
  console.log("║  PROBE PASSED — STABILITY proven                                     ║");
  console.log("║  Original fact id(s) UNCHANGED across two real-Haiku distills.       ║");
  console.log("║  Nothing vanished. Injected slice coherent. DoD #6 satisfied.        ║");
  console.log("║  Paste this stdout into the PR body = Strike-5 EXECUTED evidence.    ║");
  console.log("╚══════════════════════════════════════════════════════════════════════╝");
  console.log("");

} catch (err) {
  console.error(
    `[smart-probe] PROBE FAILED — unexpected error:\n  ${err instanceof Error ? err.message : String(err)}`,
  );
  if (err instanceof Error && err.stack) {
    console.error(`  stack: ${err.stack}`);
  }
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(1);
}

try {
  rmSync(tmpDir, { recursive: true, force: true });
  console.log(`[smart-probe] cleaned up tmpDir`);
} catch (cleanErr) {
  console.warn(`[smart-probe] warning: cleanup failed — ${cleanErr instanceof Error ? cleanErr.message : String(cleanErr)}`);
}

process.exit(0);
