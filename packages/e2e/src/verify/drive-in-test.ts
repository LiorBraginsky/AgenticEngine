/**
 * One flow of the verify driver run from a bun test: the flow's checks are the test's checks, so
 * the behaviour has one source (flows-*.ts). The run lives in the temp folder and is removed after.
 */
import { pathExists, runProcess } from "@agentic/kernel";
import { FlowCtx } from "./flow.js";
import { Run } from "./run.js";

export interface FlowOutcome {
  checks: { name: string; ok: boolean; detail: string }[];
  /** The checks that failed, and the error that stopped the flow, if any. */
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
    // The run's own temp folder (evidence and scratch); each instance already removed its HOME.
    await runProcess(["rm", "-rf", "--", run.scratch], { stdout: "ignore", timeoutMs: 30_000 });
    if (pathExists(run.scratch)) failures.push(`the run's temp folder is still there: ${run.scratch}`);
  }
  for (const c of ctx.checks) if (!c.ok) failures.push(`${c.name}: ${c.detail}`);
  if (ctx.checks.length === 0) failures.push("the flow made no checks");
  return { checks: ctx.checks, failures };
}
