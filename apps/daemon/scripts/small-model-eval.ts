/**
 * small-model-eval — how well does a brain model use Engine's memory and memory tools?
 *
 * Runs each case (src/evals/small-model/cases.ts) through the REAL brain loop and memory port,
 * on a fresh synthetic memory store per run (never your real memory), N times per model, and
 * prints pass counts and median latency per case. Live model calls: local models need their
 * server running (Ollama), cloud ones a key in the Keychain (keychain-set).
 *
 *   bun run --cwd apps/daemon small-model-eval \
 *     --models=openai-compat:qwen3:8b@ollama,openai-compat:qwen3:30b-a3b@ollama \
 *     [--repeats=3] [--cases=recall,forget-by-ordinal] [--json=/tmp/eval.json]
 *
 * For an Ollama endpoint set AGENTIC_PROVIDER_OLLAMA_BASE_URL=http://127.0.0.1:11434/v1.
 * Tools are switched on for every model in this run (AGENTIC_MODEL_TOOLS=1): the eval is
 * about whether the model can use them.
 *
 * Prints no key, prompt or memory content beyond the synthetic cases' own text.
 */
import { writeFileSync } from "node:fs";
import { createRoleBaseClient } from "../domains/models/role-client.js";
import { roleTarget } from "../domains/models/config.js";
import { CASES } from "../domains/evals/small-model/cases.js";
import { parseEvalArgs } from "../domains/evals/small-model/args.js";
import { formatReport, runEval } from "../domains/evals/small-model/runner.js";

let args;
try {
  args = parseEvalArgs(process.argv.slice(2), Bun.env);
} catch (err) {
  process.stderr.write(`[small-model-eval] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}

const cases = CASES.filter((c) => args.caseIds.includes(c.id));
const envFor = (ref: string) => ({ ...Bun.env, AGENTIC_MODEL_BRAIN: ref, AGENTIC_MODEL_TOOLS: "1" });
// Config errors (no base URL for an endpoint, …) stop the run before any call.
const configErrors = args.models.flatMap((ref) => {
  const e = roleTarget("brain", envFor(ref)).configError;
  return e === undefined ? [] : [`${ref}: ${e}`];
});
if (configErrors.length) {
  for (const e of configErrors) process.stderr.write(`[small-model-eval] ${e}\n`);
  process.exit(2);
}
const models = args.models.map((ref) => ({ label: ref, client: createRoleBaseClient("brain", { env: envFor(ref) }) }));

console.log(`[small-model-eval] ${models.length} model(s) × ${cases.length} case(s) × ${args.repeats} run(s)`);
for (const c of cases) console.log(`  ${c.id.padEnd(20)} ${c.measures}`);
console.log("");

const runs = await runEval(models, cases, args.repeats, (r) => {
  const failed = r.checks.filter((k) => !k.pass).map((k) => k.why);
  console.log(`[${r.model}] ${r.caseId} #${r.attempt}: ${r.pass ? "PASS" : "FAIL"} ${r.outcome.ms} ms${failed.length ? ` — ${failed.join("; ")}` : ""}`);
});

console.log("");
console.log(formatReport(runs));
if (args.json) {
  writeFileSync(args.json, JSON.stringify(runs, null, 2));
  console.log(`\n[small-model-eval] full runs (replies included) written to ${args.json}`);
}
