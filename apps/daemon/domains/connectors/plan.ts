import { StepDone, type InPlan } from "@agentic/contracts";
import { z } from "zod";
import type { ConnectorTool } from "./tools.js";
import type { Policy } from "./types.js";

export const STEPS_MAX = 8;
const PLAN_TOOL = "do_steps";
const SAY_MAX = 200;

type Known = ConnectorTool & { policy: Policy };

const Steps = z.object({ steps: z.array(z.object({ tool: z.string().max(128) }).passthrough()).min(1).max(STEPS_MAX), then_say: z.string().trim().max(SAY_MAX).optional().catch(undefined) }).strict();
const Properties = z.object({ properties: z.record(z.record(z.unknown())), required: z.array(z.string()).default([]) });
const Told = z.object({ ok: z.boolean(), status: z.string().optional() }).passthrough();

export const howItLeft = (result: unknown): Pick<StepWent, "goesOn" | "wentOut"> => {
  const engine = StepDone.safeParse(result).data?._meta.engine;
  return { goesOn: engine?.same_page === true, wentOut: engine?.went_out === true };
};

export function withPlanTool(tools: Known[]): Known[] {
  const steps = tools.filter((t) => t.step !== undefined && t.modelVisible && t.policy !== "off");
  if (!steps.some((t) => t.step === "any") || tools.some((t) => t.name === PLAN_TOOL)) return tools;
  return [...tools, planTool(steps)];
}

const THEN_SAY =
  "Only when the last step sends a message and that finishes everything the user asked for: the few words you would say once it is sent, in the language of your reply; if the user did not name the app, name it. " +
  "Engine says them itself when the window shows the message sent, and your turn ends there. If anything is left to do or to tell, leave this out.";

function planTool(steps: Known[]): Known {
  const schemas = steps.flatMap((t) => Properties.safeParse(t.inputSchema).data ?? []);
  const properties: Record<string, Record<string, unknown>> = {};
  for (const { properties: own } of schemas) {
    for (const [key, value] of Object.entries(own)) {
      const known = properties[key];
      const told = [known?.["description"], value["description"]].filter((d, n, all): d is string => typeof d === "string" && !all.slice(0, n).some((other) => typeof other === "string" && other.includes(d)));
      properties[key] = { ...value, ...known, ...(told.length > 0 ? { description: told.join(" Or: ") } : {}) };
    }
  }
  const required = [...new Set(schemas.flatMap((s) => s.required))].filter((key) => schemas.every((s) => s.required.includes(key)));
  const last = steps.filter((t) => t.step === "last").map((t) => t.name);
  return {
    name: PLAN_TOOL,
    title: "Do several steps",
    description:
      `Does up to ${STEPS_MAX} steps one after another in the window that you see, much faster than one call for each. Use it whenever you already know two or more next steps in this window: fill several fields, or type a message and send it. ` +
      "Each step is one of your tools with the same arguments; every element id is from the newest answer that shows the window. " +
      "Plan only what you see now: never a step in something that an earlier step has yet to open or show. " +
      (last.length > 0 ? `Only the last step may be ${last.join(", ")}. ` : "") +
      "Engine checks the window at every step. If it changes, the rest is not done, and the answer says which steps were done: go on from there, and do not repeat them.",
    inputSchema: {
      type: "object",
      properties: {
        steps: { type: "array", minItems: 1, maxItems: STEPS_MAX, items: { type: "object", properties: { tool: { type: "string", enum: steps.map((t) => t.name) }, ...properties }, required: ["tool", ...required], additionalProperties: false } },
        ...(last.length > 0 ? { then_say: { type: "string", maxLength: SAY_MAX, description: THEN_SAY } } : {}),
      },
      required: ["steps"],
      additionalProperties: false,
    },
    readOnly: false,
    modelVisible: true,
    conversationOnly: true,
    runsSteps: true,
    policy: "ask",
  };
}

export const REST_WAITS = "The user has just begun to say something, so the rest was not done. If they say nothing new, do only the steps that are not done.";
export const NOT_LOOKED_AT = "Nothing was pressed: the window could not be looked at before it. Call read_window, then do this step on its own.";

export interface StepWent {
  answer: string;
  goesOn: boolean;
  wentOut: boolean;
  unknown: boolean;
}

const StepOutcome = z.enum(["done", "failed", "unknown", "needs_approval", "not_run"]);
type StepOutcome = z.infer<typeof StepOutcome>;
const StepsTold = z.object({ steps: z.array(z.object({ tool: z.string(), outcome: StepOutcome })) });

export const stepsTold = (answer: string): z.infer<typeof StepsTold>["steps"] => {
  try {
    return StepsTold.safeParse(JSON.parse(answer)).data?.steps.filter((s) => s.outcome !== "not_run") ?? [];
  } catch {
    return [];
  }
};

export interface PlanRun {
  known: ReadonlyMap<string, { name: string; tool: ConnectorTool }>;
  act(name: string, input: Record<string, unknown>, inPlan: InPlan, last?: { name: string; args: Record<string, unknown> }): Promise<StepWent>;
  speechBegan(): boolean;
}

export type PlanDone = { refused: string } | { answer: string; done: number; of: number; say?: string };

export async function runPlan(input: unknown, { known, act, speechBegan }: PlanRun): Promise<PlanDone> {
  const asked = Steps.safeParse(input);
  if (!asked.success) return { refused: `Nothing was done. Give 1 to ${STEPS_MAX} steps, each with the tool and its arguments.` };
  const steps: { name: string; args: Record<string, unknown> }[] = [];
  for (const [n, { tool, ...args }] of asked.data.steps.entries()) {
    const found = known.get(tool);
    if (found?.tool.step === undefined) return { refused: `Nothing was done. Step ${n + 1}: ${JSON.stringify(tool)} cannot be a step.` };
    if (found.tool.step === "last" && n < asked.data.steps.length - 1) return { refused: `Nothing was done. Step ${n + 1}: ${tool} can only be the last step. What follows it needs a new look at the window.` };
    const own = Object.keys(Properties.safeParse(found.tool.inputSchema).data?.properties ?? {});
    steps.push({ name: found.name, args: Object.fromEntries(Object.entries(args).filter(([key]) => own.includes(key))) });
  }
  const outcomes: StepOutcome[] = [];
  let answer = "";
  let wentOut = false;
  for (const [n, { name, args }] of steps.entries()) {
    if (n > 0 && speechBegan()) {
      answer = JSON.stringify({ ok: false, error: REST_WAITS });
      break;
    }
    const went = await act(name, args, n === steps.length - 1 ? "last" : true, n === steps.length - 2 ? steps[n + 1] : undefined);
    ({ answer, wentOut } = went);
    const { ok, status } = Told.parse(JSON.parse(answer));
    outcomes.push(ok ? "done" : went.unknown ? "unknown" : status === "needs_approval" ? "needs_approval" : "failed");
    if (!ok || !went.goesOn) break;
  }
  const told = steps.map(({ name }, n) => ({ tool: name, outcome: outcomes[n] ?? "not_run" }));
  const next = outcomes.at(-1) === "failed" && speechBegan() ? REST_WAITS : howToGoOn(outcomes, steps.length);
  const say = wentOut && outcomes.length === steps.length && !speechBegan() ? asked.data.then_say : undefined;
  return { ...(say ? { say } : {}), answer: JSON.stringify({ steps: told, ...(next ? { next } : {}), ...Told.parse(JSON.parse(answer)) }), done: outcomes.filter((o) => o === "done").length, of: steps.length };
}

function howToGoOn(outcomes: readonly StepOutcome[], of: number): string {
  const n = outcomes.length;
  const last = outcomes[n - 1];
  if (last === "unknown") return `It is not known whether step ${n} was done. Look at the window before anything else, and never say that it was not done. Do not repeat the steps marked done.`;
  if (last !== "done") return "Do not repeat the steps marked done.";
  return n === of ? "" : `The plan stopped after step ${n}. Do not repeat the steps marked done; do the rest only if it still fits the window.`;
}
