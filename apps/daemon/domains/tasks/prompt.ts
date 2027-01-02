import type { ModelMessage, ModelThought } from "../models/index.js";
import { parseJson, readAnswerNote, type AnswerProblem } from "./model-answer.js";
import type { TaskStep } from "./store.js";
import { readStepText } from "./texts.js";

const RESULT_SHARE = 8;
const STEP_OVERHEAD_CHARS = 40;

export const resultLimit = (budgetChars: number): number => Math.floor(budgetChars / RESULT_SHARE);

const PROBLEM_NOTES: Record<AnswerProblem, string> = {
  cut: "Your last answer was cut off before its end, so nothing in it was used. Answer again, shorter, or do the work in smaller steps.",
  empty: "Your last answer was empty. Use a tool, or write the final result.",
  written_call: "You wrote a tool call as text, so nothing ran. Call the tool itself, or write the final result in plain words.",
};

type Shown = "full" | "pointer" | "dropped";

export type Thoughts = ReadonlyMap<number, readonly ModelThought[]>;

export interface PromptInput {
  steps: readonly TaskStep[];
  modelRef: string;
  budgetChars: number;
  fixedChars: number;
  thoughts?: Thoughts;
}

export interface TaskPrompt {
  messages: ModelMessage[];
  chars: number;
}

const pointer = (n: number): string => `[step ${n} is hidden; read_result(${n}) shows it]`;

export function capResult(text: string, limit: number, n: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[cut after ${limit} of ${text.length} characters; read_result(${n}) shows the rest]`;
}

export function buildPrompt(input: PromptInput): TaskPrompt | undefined {
  const limit = resultLimit(input.budgetChars);
  const cost = (step: TaskStep, shown: Shown): number => {
    if (step.kind === "user") return STEP_OVERHEAD_CHARS + textOf(step).length;
    if (shown === "dropped") return 0;
    if (step.kind === "model") {
      const { problem } = readAnswerNote(step.input);
      return STEP_OVERHEAD_CHARS + (step.output ?? "").length + (problem ? PROBLEM_NOTES[problem].length : 0);
    }
    const body = shown === "full" ? argsOf(step, limit).length + capResult(resultOf(step), limit, step.n).length : 2 * pointer(step.n).length;
    return STEP_OVERHEAD_CHARS + (step.name ?? "").length + body;
  };

  const { budgetChars } = input;
  const steps = input.steps.filter((s) => s.kind !== "user" || s.answer !== "deny");
  const target = Math.floor(budgetChars / 2);
  let chars = input.fixedChars;
  let hidden = 0;
  let dropped = 0;
  let unitStart = 0;
  for (const [i, step] of steps.entries()) {
    if (step.kind !== "tool") unitStart = i;
    chars += cost(step, "full");
    if (chars <= budgetChars) continue;
    for (; chars > target && hidden < i; hidden++) chars += cost(steps[hidden]!, "pointer") - cost(steps[hidden]!, "full");
    while (chars > target && dropped < unitStart) {
      do {
        chars += cost(steps[dropped]!, "dropped") - cost(steps[dropped]!, dropped < hidden ? "pointer" : "full");
        dropped++;
      } while (steps[dropped]?.kind === "tool" && dropped < unitStart);
    }
  }
  if (chars > budgetChars) return undefined;
  const shown = (i: number): Shown => (i < dropped ? "dropped" : i < hidden ? "pointer" : "full");
  const thoughts = newestThoughts(input, steps.filter((s, i) => s.kind === "model" && s.modelRef === input.modelRef && shown(i) === "full"), budgetChars - chars);
  return { messages: render(steps, input.modelRef, shown, limit, thoughts), chars };
}

const argsOf = (step: TaskStep, limit: number): string => ((step.input ?? "").length > limit ? pointer(step.n) : (step.input ?? ""));

const resultOf = (step: TaskStep): string => readStepText(step.output)?.text ?? "";

const textOf = (step: TaskStep): string => readStepText(step.input)?.text ?? "";

const thoughtChars = (thoughts: readonly ModelThought[]): number => thoughts.reduce((sum, t) => sum + t.text.length + (t.replay ? JSON.stringify(t.replay).length : 0), 0);

function newestThoughts({ thoughts }: PromptInput, steps: readonly TaskStep[], room: number): Thoughts {
  const kept = new Map<number, readonly ModelThought[]>();
  let left = room;
  for (const { n } of steps.toReversed()) {
    const own = thoughts?.get(n);
    if (own === undefined) continue;
    left -= thoughtChars(own);
    if (left < 0) break;
    kept.set(n, own);
  }
  return kept;
}

function render(steps: readonly TaskStep[], modelRef: string, shown: (i: number) => Shown, limit: number, thoughts: Thoughts): ModelMessage[] {
  const messages: ModelMessage[] = [];
  const say = (content: string): void => void messages.push({ role: "user", content });
  let saidDropped = false;
  for (const [i, step] of steps.entries()) {
    if (step.kind === "user") {
      say(textOf(step));
    } else if (shown(i) === "dropped") {
      if (!saidDropped) say("[older steps are hidden; read_result(step number) shows one]");
      saidDropped = true;
    } else if (step.kind === "model") {
      const tools = toolsAfter(steps, i).map((t, k) => ({ step: t, full: shown(i + 1 + k) === "full" }));
      messages.push(...unit(step, tools, step.modelRef === modelRef, limit, thoughts.get(step.n)));
    }
  }
  return messages;
}

function toolsAfter(steps: readonly TaskStep[], model: number): TaskStep[] {
  const end = steps.findIndex((s, i) => i > model && s.kind !== "tool");
  return steps.slice(model + 1, end === -1 ? undefined : end);
}

function unit(model: TaskStep, tools: { step: TaskStep; full: boolean }[], own: boolean, limit: number, thoughts?: readonly ModelThought[]): ModelMessage[] {
  const content = model.output ?? "";
  const { problem, replay } = readAnswerNote(model.input);
  const result = (t: { step: TaskStep; full: boolean }): string => (t.full ? capResult(resultOf(t.step), limit, t.step.n) : pointer(t.step.n));
  const args = (t: { step: TaskStep; full: boolean }): string => (t.full ? argsOf(t.step, limit) : pointer(t.step.n));
  const messages: ModelMessage[] = [];
  if (tools.length > 0 && own) {
    messages.push({
      role: "assistant",
      content,
      ...(thoughts ? { thoughts } : {}),
      toolCalls: tools.map((t, k) => ({
        id: idOf(t.step),
        name: t.step.name ?? "",
        input: parseJson(args(t)) ?? { hidden: pointer(t.step.n) },
        ...(replay?.[String(k)] ? { replay: replay[String(k)] } : {}),
      })),
    });
    messages.push({ role: "tool", results: tools.map((t) => ({ callId: idOf(t.step), name: t.step.name ?? "", content: result(t) })) });
  } else {
    if (content.trim() !== "") messages.push({ role: "assistant", content });
    if (tools.length > 0) {
      const lines = tools.map((t) => `${t.step.name} ${args(t)}\n${result(t)}`);
      messages.push({ role: "user", content: `[Tools used so far and what they returned]\n${lines.join("\n\n")}` });
    }
  }
  if (problem) messages.push({ role: "user", content: PROBLEM_NOTES[problem] });
  return messages;
}

const idOf = (step: TaskStep): string => step.callId ?? `step-${step.n}`;
