import { pathExists, runProcess } from "@agentic/kernel";
import { FlowCtx } from "./flow.js";
import { Run } from "./run.js";

export interface FlowOutcome {
  checks: { name: string; ok: boolean; detail: string }[];
  failures: string[];
}

export async function driveInTest(flow: string, drive: (run: Run, ctx: FlowCtx) => Promise<void>): Promise<FlowOutcome> {
  const run = Run.throwaway();
  const ctx = new FlowCtx(flow, run);
  const failures: string[] = [];
  try {
    await drive(run, ctx);
  } catch (e) {
    failures.push(`stopped: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await runProcess(["rm", "-rf", "--", run.scratch], { stdout: "ignore", timeoutMs: 30_000 });
    if (pathExists(run.scratch)) failures.push(`the run's temp folder is still there: ${run.scratch}`);
  }
  for (const c of ctx.checks) if (!c.ok) failures.push(`${c.name}: ${c.detail}`);
  if (ctx.checks.length === 0) failures.push("the flow made no checks");
  return { checks: ctx.checks, failures };
}
