/** CLI arguments for scripts/small-model-eval.ts. Fail-closed: an unknown flag or case errors. */
import { parseModelRef } from "../../models/config.js";
import { CASES } from "./cases.js";

export interface EvalArgs {
  models: string[];
  repeats: number;
  caseIds: string[];
  json?: string;
}

export function parseEvalArgs(argv: string[], env: Record<string, string | undefined>): EvalArgs {
  const out: EvalArgs = { models: [], repeats: 3, caseIds: CASES.map((c) => c.id) };
  for (const a of argv) {
    const [k, v = ""] = a.split(/=(.*)/s, 2) as [string, string?];
    if (!v) throw new Error(`"${k}" needs a value (${k}=…)`);
    if (k === "--models") out.models = [...new Set(v.split(",").map((s) => s.trim()).filter(Boolean))];
    else if (k === "--repeats") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error(`--repeats must be 1..20, got "${v}"`);
      out.repeats = n;
    } else if (k === "--cases") {
      const ids = v.split(",").map((s) => s.trim()).filter(Boolean);
      const unknown = ids.filter((id) => !CASES.some((c) => c.id === id));
      if (unknown.length) throw new Error(`unknown case(s): ${unknown.join(", ")} (known: ${CASES.map((c) => c.id).join(", ")})`);
      out.caseIds = [...new Set(ids)];
    } else if (k === "--json") out.json = v;
    else throw new Error(`unknown argument "${a}"`);
  }
  if (out.models.length === 0 && env.AGENTIC_MODEL_BRAIN) out.models = [env.AGENTIC_MODEL_BRAIN];
  if (out.models.length === 0) throw new Error("no model: pass --models=<ref>[,<ref>…] or set AGENTIC_MODEL_BRAIN");
  for (const m of out.models) {
    const p = parseModelRef(m);
    if (!p.ok) throw new Error(`bad model ref "${m}": ${p.detail}`);
  }
  return out;
}
