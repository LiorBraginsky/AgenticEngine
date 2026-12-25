import { TASK_STATUSES, type TaskAsk, type TaskRow, type TaskStatus } from "@agentic/contracts";
import { z } from "zod";
import { visibleText } from "./card.js";
import type { Task, TaskStep, TaskStore } from "./store.js";
import { readStepText } from "./texts.js";
import { readCall } from "./tool.js";
import { writtenPaths } from "./written-file.js";

const FOUND_MAX = 15;
const FILES_MAX = 10;
const STEPS_MAX = 25;
const LINE_CHARS_MAX = 200;
const ASK_CHARS_MAX = 1000;
const RESULT_CHARS_MAX = 8000;

export interface LookUpDeps {
  store: TaskStore;
  home: string;
  row: (task: Task) => TaskRow;
}

export interface FindQuery {
  query?: string | undefined;
  state?: TaskStatus | undefined;
  skip?: number | undefined;
}

export interface ReadFrom {
  step?: number | undefined;
  character?: number | undefined;
}

const Target = z.object({
  path: z.string().optional().catch(undefined),
  url: z.string().optional().catch(undefined),
  query: z.string().optional().catch(undefined),
  argv: z.array(z.string()).optional().catch(undefined),
});

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).toWellFormed()}…` : text);
const at = (ms: number): string => new Date(ms).toString();
const wordsOf = (text: string): string[] => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== ""))];

function waitsFor(ask: TaskAsk): Record<string, unknown> {
  switch (ask.kind) {
    case "start":
      return { permission: "to start" };
    case "file":
    case "folder":
      return { permission: `to use this ${ask.kind}`, path: ask.path };
    case "internet":
      return { permission: "to let commands use the internet", folder: ask.folder };
    case "connector":
      return { permission: "to use a connector", connector: ask.connector, tool: ask.tool };
    case "change":
      return { permission: `to ${ask.action} a file`, path: ask.path };
    case "command":
      return { permission: "to run a command", command: cut(ask.argv.join(" "), LINE_CHARS_MAX), folder: ask.folder };
    case "plan":
      return { permission: "to use this plan in the background", plan: ask.plan };
  }
}

const PAUSES: Record<NonNullable<TaskRow["pausedBy"]>, string> = {
  offline: "the internet or the AI service to answer",
  busy: "the AI service, which has too many requests now",
  away: "a connector or a server that does not answer",
};

function waiting(row: TaskRow): Record<string, unknown> {
  if (row.card !== null) return { waits_for: { ...waitsFor(row.card.ask), answer: "only the user can answer, with a button on the task's card" } };
  if (row.status !== "working" || !row.pausedBy) return {};
  return { waits_for: { for: PAUSES[row.pausedBy], ...(row.awayFrom === undefined ? {} : { name: row.awayFrom }), ...(row.retryAt === null ? {} : { next_try: at(row.retryAt) }) } };
}

const filesOf = (steps: readonly TaskStep[], home: string): Record<string, unknown> => {
  const paths = writtenPaths(steps, home);
  if (paths.length === 0) return {};
  return { files: paths.slice(-FILES_MAX).map(visibleText), ...(paths.length > FILES_MAX ? { more_files: paths.length - FILES_MAX } : {}) };
};

function stepOf(step: TaskStep): Record<string, unknown> {
  const { n, status } = step;
  if (step.kind === "user") return { n, asked: visibleText(cut(readStepText(step.input)?.text ?? "", ASK_CHARS_MAX)) };
  if (step.kind === "model") return { n, said: visibleText(cut(step.output ?? "", LINE_CHARS_MAX)) };
  const { path, url, query, argv } = readCall(Target, step) ?? {};
  const target = path ?? url ?? argv?.join(" ") ?? query;
  const output = readStepText(step.output)?.text;
  return {
    n,
    did: step.name,
    ...(target === undefined ? {} : { with: visibleText(cut(target, LINE_CHARS_MAX)) }),
    ...(status === "done" ? {} : { state: status }),
    ...(step.answer === "deny" ? { denied: "the user did not allow it" } : {}),
    ...(output === undefined ? {} : { got: visibleText(cut(output, LINE_CHARS_MAX)) }),
  };
}

export class TaskLookUp {
  constructor(private readonly deps: LookUpDeps) {}

  find({ query, state, skip = 0 }: FindQuery, brief: (task: Task) => Record<string, unknown>): Record<string, unknown> {
    const { store, home } = this.deps;
    const all = store.tasks(state === undefined ? TASK_STATUSES : [state], -1);
    const words = wordsOf(query ?? "");
    const matched = words.length === 0 ? all : this.matching(all, words);
    const missed = matched.length === 0 && all.length > 0;
    const from = missed ? all : matched;
    const page = from.slice(skip, skip + FOUND_MAX);
    const made = store.madeBy(page.map((t) => t.id));
    const left = from.length - skip - page.length;
    return {
      ok: true,
      found: matched.length,
      ...(missed ? { note: `Nothing has these words. These are the newest of all ${all.length}: look through them, or try other words.` } : {}),
      tasks: page.map((t) => {
        const row = this.deps.row(t);
        return {
          ...brief(t),
          started: at(t.createdAt),
          ...(t.endedAt === null ? {} : { ended: at(t.endedAt) }),
          ...waiting(row),
          ...filesOf(made.get(t.id) ?? [], home),
          ...(row.resultLine === null ? {} : { result_begins: row.resultLine }),
        };
      }),
      ...(left > 0 ? { more: left, next_skip: skip + page.length } : {}),
    };
  }

  details(task: Task, from: ReadFrom): Record<string, unknown> {
    const { store, home } = this.deps;
    const steps = store.steps(task.id);
    const firstShown = from.step ?? Math.max(1, steps.length - STEPS_MAX + 1);
    const shown = steps.filter((s) => s.n >= firstShown).slice(0, STEPS_MAX);
    const last = shown.at(-1)?.n ?? steps.length;
    const start = from.character ?? 0;
    const result = task.result?.slice(start, start + RESULT_CHARS_MAX).toWellFormed();
    const end = start + (result?.length ?? 0);
    return {
      started: at(task.createdAt),
      ...(task.endedAt === null ? {} : { ended: at(task.endedAt) }),
      ...waiting(this.deps.row(task)),
      ...filesOf(steps, home),
      ...(result === undefined ? {} : { result }),
      ...(task.result !== null && end < task.result.length
        ? { note: `${start === 0 ? "Only the beginning" : "Only a part"} of the result, up to character ${end} of ${task.result.length}. Go on with from_character ${end}.` }
        : {}),
      steps: shown.map(stepOf),
      ...(firstShown > 1 ? { earlier_steps: firstShown - 1 } : {}),
      ...(last < steps.length ? { later_steps: steps.length - last } : {}),
    };
  }

  private matching(tasks: readonly Task[], words: readonly string[]): Task[] {
    const made = this.deps.store.madeBy(tasks.map((t) => t.id));
    return tasks
      .map((task) => {
        const steps = made.get(task.id) ?? [];
        const said = steps.map((s) => (s.kind === "user" ? readStepText(s.input)?.text ?? "" : ""));
        const text = [task.title, task.result ?? "", ...said, ...writtenPaths(steps, this.deps.home)].join("\n").toLowerCase();
        return { task, score: words.filter((w) => text.includes(w)).length };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((m) => m.task);
  }
}
