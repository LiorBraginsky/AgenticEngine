import { writeFileSync } from "node:fs";
import { createRoleBaseClient, roleTarget } from "../domains/models/index.js";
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
