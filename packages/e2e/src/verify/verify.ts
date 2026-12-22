/**
 * verify-engine: drive Engine the way a user does and keep the proof (.claude/skills/verify-engine).
 *
 *   bun packages/e2e/src/verify/verify.ts launch              start the base instance; stays up (run it in the background)
 *   bun packages/e2e/src/verify/verify.ts doctor              read-only: is the base instance worth driving?
 *   bun packages/e2e/src/verify/verify.ts drive F1 [F3 ...]   drive flows, each on a fresh instance
 *   bun packages/e2e/src/verify/verify.ts drive all           every automated flow (F12 and F17 excluded)
 *   bun packages/e2e/src/verify/verify.ts drive F12 [--build] the built app's daemon (opt-in; --build rebuilds it)
 *   bun packages/e2e/src/verify/verify.ts turn "<text>"       one typed turn on the base instance
 *   bun packages/e2e/src/verify/verify.ts api GET /settings   one authorized call to the base instance
 *   bun packages/e2e/src/verify/verify.ts cleanup             stop what this run started; keep the evidence
 *
 * Isolation, before anything else is imported: this process installs the test Keychain guard and
 * the in-memory fake Keychain (test-setup/child-isolation.ts), so `security` cannot run here and
 * every child process (each daemon, the voice worker, `bun test`) preloads the same guard.
 */
import "../../../../test-setup/child-isolation.js";
import { ensureDir, hostEnv, which } from "@agentic/kernel";
import { join } from "node:path";
import { z } from "zod";
import { closeBrowser, runScript } from "../harness.js";
import { Blocked, FlowCtx, type FlowResult } from "./flow.js";
import { f12BuiltApp, setToolchainHome } from "./flow-app.js";
import { f10ExternalAgents, f14OneConversation, f3Memory, f5Voice, f6Connectors, f9Access, needPython } from "./flows-daemon.js";
import { f11Reset, f13VoiceOff, f15VoiceGoodbye, f16ModelChange, f1TextTurn, f2Onboarding, f4Settings, f7Rituals, f8Proactive } from "./flows-overlay.js";
import { apiCommand, cleanup, doctor, launch, turnCommand } from "./instance.js";
import { readJson, Run, say, writeJson } from "./run.js";

type Drive = (run: Run, ctx: FlowCtx) => Promise<void>;

const FLOWS: Record<string, { title: string; drive: Drive; voice?: boolean }> = {
  F1: { title: "typed turn with an answer", drive: f1TextTurn },
  F2: { title: "first run: onboarding, languages, a key", drive: f2Onboarding },
  F3: { title: "memory: remember, recall, correct, forget", drive: f3Memory },
  F4: { title: "settings: change, read back, bad save refused", drive: f4Settings },
  F5: { title: "voice: hotkey, phrase, spoken answer, mute", drive: f5Voice, voice: true },
  F6: { title: "connectors: ready, read, action waits for Allow", drive: f6Connectors },
  F7: { title: "rituals: due run started in the same conversation", drive: f7Rituals },
  F8: { title: "proactive card; Never for this saved", drive: f8Proactive },
  F9: { title: "access: no token 401, foreign Origin 403", drive: f9Access },
  F10: { title: "external agents: off registers nothing, on has the bridge", drive: f10ExternalAgents },
  F11: { title: "reset: asks, then the shell wipes and restarts", drive: f11Reset },
  F13: { title: "voice off: burgundy mic, nothing turns it on", drive: f13VoiceOff, voice: true },
  F14: { title: "one conversation across a restart", drive: f14OneConversation },
  F15: { title: "goodbye by voice closes the pill", drive: f15VoiceGoodbye, voice: true },
  F16: { title: "model changed in Settings answers the next turn", drive: f16ModelChange },
};
const MANUAL: Record<string, string> = {
  F17: "reply language per sentence: manual only (real voice models). see the verify-engine skill, features/voice.md",
};

const SummarySchema = z.array(z.object({ flow: z.string(), verdict: z.enum(["PASS", "FAIL", "BLOCKED"]), evidence: z.string(), seconds: z.number(), error: z.string().optional() }));

async function driveFlows(ids: readonly string[], build: boolean): Promise<boolean> {
  const run = Run.currentOrCreate();
  const home = join(run.scratch, "home");
  ensureDir(home, { mode: 0o700 });
  setToolchainHome(hostEnv()["HOME"]);
  hostEnv()["HOME"] = home;
  say(`run ${run.id}; evidence in ${run.dir}`);
  const results: FlowResult[] = [];
  try {
    for (const id of ids) {
      if (MANUAL[id] !== undefined) {
        say(`${id}: MANUAL (${MANUAL[id]})`);
        continue;
      }
      const flow = FLOWS[id];
      if (id !== "F12" && flow === undefined) {
        say(`${id}: unknown flow id (known: ${[...Object.keys(FLOWS), "F12", "F17"].join(", ")})`);
        results.push({ flow: id, verdict: "FAIL", checks: [], error: "unknown flow id", evidence: "", seconds: 0 });
        continue;
      }
      const ctx = new FlowCtx(id, run);
      const t0 = Date.now();
      say(`── ${id}: ${id === "F12" ? "the built app's daemon" : flow?.title}`);
      let verdict: FlowResult["verdict"] = "PASS";
      let error: string | undefined;
      try {
        if (flow?.voice === true) needPython(ctx, which("python3"));
        if (id === "F12") await f12BuiltApp(run, ctx, build);
        else await flow!.drive(run, ctx);
        if (ctx.checks.length === 0 || ctx.checks.some((c) => !c.ok)) verdict = "FAIL";
      } catch (e) {
        verdict = e instanceof Blocked ? "BLOCKED" : "FAIL";
        error = e instanceof Error ? (e.stack ?? e.message) : String(e);
        ctx.note(`${verdict}: ${e instanceof Error ? e.message : String(e)}`);
      }
      const result: FlowResult = { flow: id, verdict, checks: ctx.checks, ...(error !== undefined ? { error } : {}), evidence: ctx.dir, seconds: Math.round((Date.now() - t0) / 1000) };
      ctx.json("result.json", result);
      results.push(result);
      say(`${id}: ${verdict} (${result.seconds}s) evidence ${ctx.dir}`);
    }
  } finally {
    await closeBrowser();
  }
  const summaryPath = join(run.dir, "summary.json");
  const earlier = readJson(summaryPath, SummarySchema) ?? [];
  const merged = [...earlier.filter((r) => !results.some((n) => n.flow === r.flow)), ...results];
  writeJson(summaryPath, merged.map(({ flow, verdict, evidence, seconds, error }) => ({ flow, verdict, evidence, seconds, ...(error !== undefined ? { error: error.split("\n")[0] } : {}) })));
  say("summary:");
  for (const r of results) say(`  ${r.flow.padEnd(4)} ${r.verdict.padEnd(7)} ${r.evidence}`);
  say(`summary file: ${summaryPath}`);
  return results.every((r) => r.verdict === "PASS");
}

async function main(argv: readonly string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "launch":
      await launch();
      return 0;
    case "doctor":
      return (await doctor()) ? 0 : 1;
    case "drive": {
      const build = rest.includes("--build");
      const ids = rest.filter((a) => a !== "--build").map((a) => a.toUpperCase());
      if (ids.length === 0) {
        say("drive what? F1 … F16, all, or F12 [--build]");
        return 2;
      }
      const list = ids.includes("ALL") ? [...Object.keys(FLOWS), ...Object.keys(MANUAL)] : ids;
      return (await driveFlows(list, build)) ? 0 : 1;
    }
    case "turn":
      if (rest[0] === undefined) return 2;
      await turnCommand(rest.join(" "));
      return 0;
    case "api":
      if (rest[0] === undefined || rest[1] === undefined) return 2;
      await apiCommand(rest[0], rest[1], rest[2]);
      return 0;
    case "cleanup":
      return (await cleanup()) ? 0 : 1;
    default:
      say("commands: launch | doctor | drive <F-id ...|all> [--build] | turn <text> | api <METHOD> <PATH> [json] | cleanup");
      return 2;
  }
}

let args: readonly string[] = [];
runScript((argv) => {
  args = argv;
  return 0;
});
const code = await main(args);
runScript(() => code);
