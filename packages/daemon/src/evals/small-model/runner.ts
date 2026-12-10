/**
 * Runs eval cases through the REAL brain loop (createBrainProvider → tool loop →
 * MemoryActionPort → MemoryStore in a temp dir). Only the ModelClient is chosen by the
 * caller: a live model for the real eval, a scripted one in tests.
 *
 * Synthetic memory only: every case gets a fresh store in a temp dir, never the user's.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../../memory/store.js";
import { WriteGate } from "../../memory/write-gate.js";
import { RuleBasedScanner } from "../../memory/scanner/memory-scanner.js";
import { MemoryActionPort } from "../../memory/memory-action-port.js";
import { HybridRanker } from "../../memory/embedding/hybrid-ranker.js";
import { createBrainProvider } from "../../providers/brain-provider.js";
import { REMEMBERED_LABEL } from "../../providers/system-prompt.js";
import type { ProviderSessionState } from "../../providers/provider.js";
import { observeModelClient } from "../../models/observe.js";
import type { ModelClient } from "../../models/types.js";
import type { Check, EvalCase, Outcome } from "./cases.js";

export async function runCase(c: EvalCase, client: ModelClient, now: () => number = performance.now.bind(performance)): Promise<Outcome> {
  const dir = mkdtempSync(join(tmpdir(), "small-model-eval-"));
  let store: MemoryStore | null = null;
  try {
    const st = (store = new MemoryStore({ dataDir: dir }));
    const scanner = new RuleBasedScanner();
    // As in production (index.ts): a fact ranker ⇒ memory_search is declared and the prompt
    // with search is used. Lexical only here (no embedding download).
    const port = new MemoryActionPort(st, new WriteGate(st, scanner), scanner, new HybridRanker(st, null));
    // Remembered facts come from an EARLIER thread, as in production.
    const originThread = st.createThread();
    const threadId = st.createThread();
    const ordinalMap = new Map<number, string>();
    c.remembered.forEach((fact, i) => {
      const id = st.insertFact(
        { fact, canonical: fact.toLowerCase(), provenance: `thread:${originThread}`, scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [] },
        "small-model-eval",
      );
      ordinalMap.set(i + 1, id);
    });

    const toolCalls: Outcome["toolCalls"] = [];
    const provider = createBrainProvider({
      memoryActionPort: port,
      modelClient: observeModelClient(client, {
        onEvent: (ev) => {
          if (ev.type === "tool_call") toolCalls.push({ name: ev.call.name, input: ev.call.input });
        },
      }),
    });
    const state: ProviderSessionState = {
      phase: "done",
      session_id: "",
      messages: [
        ...c.remembered.map((fact, i) => ({ role: "user" as const, content: `${REMEMBERED_LABEL}${i + 1}. ${fact}` })),
        ...(c.history ?? []),
      ],
      memoryActionSlice: { threadId, ordinalMap },
      rememberedCount: c.remembered.length,
    };

    const t0 = now();
    const r = await provider.advance(state, { type: "session_start", trigger: "user", text: c.userText, client_session_id: `eval-${c.id}` });
    const ms = Math.round(now() - t0);
    const factsAfter = st.readDistilledFacts(1000).map((f) => f.fact);
    return r.ok
      ? { ok: true, finalText: r.finalText ?? "", toolCalls, factsAfter, ms }
      : { ok: false, error: `${r.error.kind}: ${r.error.detail}`, finalText: "", toolCalls, factsAfter, ms };
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface CaseRun {
  model: string;
  caseId: string;
  attempt: number;
  outcome: Outcome;
  checks: Check[];
  pass: boolean;
}

export async function runEval(
  models: Array<{ label: string; client: ModelClient }>,
  cases: readonly EvalCase[],
  repeats: number,
  onRun?: (r: CaseRun) => void,
): Promise<CaseRun[]> {
  const runs: CaseRun[] = [];
  for (const m of models) {
    for (const c of cases) {
      for (let attempt = 1; attempt <= repeats; attempt++) {
        // One broken run must not lose the whole multi-model run.
        const outcome = await runCase(c, m.client).catch(
          (err: unknown): Outcome => ({ ok: false, error: err instanceof Error ? err.message : String(err), finalText: "", toolCalls: [], factsAfter: [], ms: 0 }),
        );
        const checks = c.grade(outcome);
        const run = { model: m.label, caseId: c.id, attempt, outcome, checks, pass: checks.every((k) => k.pass) };
        runs.push(run);
        onRun?.(run);
      }
    }
  }
  return runs;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const mid = s.length / 2;
  return Number.isInteger(mid) ? Math.round((s[mid - 1]! + s[mid]!) / 2) : s[Math.floor(mid)]!;
}

/** One line per model × case: passes/attempts and median latency; then a total per model. */
export function formatReport(runs: CaseRun[]): string {
  const lines: string[] = [];
  const models = [...new Set(runs.map((r) => r.model))];
  for (const m of models) {
    const mine = runs.filter((r) => r.model === m);
    lines.push(`model ${m}`);
    for (const id of [...new Set(mine.map((r) => r.caseId))]) {
      const rs = mine.filter((r) => r.caseId === id);
      const passed = rs.filter((r) => r.pass).length;
      const failedWhy = [...new Set(rs.flatMap((r) => r.checks.filter((k) => !k.pass).map((k) => k.why)))];
      lines.push(
        `  ${id.padEnd(20)} ${passed}/${rs.length}  median ${median(rs.map((r) => r.outcome.ms))} ms${failedWhy.length ? `  — ${failedWhy.join("; ")}` : ""}`,
      );
    }
    const total = mine.filter((r) => r.pass).length;
    lines.push(`  TOTAL ${total}/${mine.length} (${mine.length ? Math.round((100 * total) / mine.length) : 0}%)`);
  }
  return lines.join("\n");
}
