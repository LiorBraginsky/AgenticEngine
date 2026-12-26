import { TASK_STATUSES, type TaskAsk, type TaskRow, type TaskStatus } from "@agentic/contracts";
import { visibleText } from "./card.js";
import type { MadeStep, Task, TaskStep, TaskStore } from "./store.js";
import { readStepText } from "./texts.js";
import { readCall } from "./tool.js";
import { cut, LINE_CHARS_MAX, Targets } from "./view-routes.js";
import { stillThere, writtenPaths, type FileStep } from "./written-file.js";

const FOUND_MAX = 10;
const FILES_MAX = 10;
const STEPS_MAX = 15;
const OTHER_STATES = "Nothing in this state has these words. These tasks in other states have them.";
const ASK_CHARS_MAX = 1000;
const PART_CHARS_MAX = 8000;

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

const at = (ms: number): string => new Date(ms).toString();
export const comparable = (text: string): string => text.normalize("NFC").toLowerCase();
const wordsOf = (text: string): string[] => [...new Set(comparable(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== ""))];

function waitsFor(ask: TaskAsk): Record<string, unknown> {
  switch (ask.kind) {
    case "start":
      return { permission: ask.starts === "message" ? "to pass on a new message" : "to start" };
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
    case "move":
      return { permission: "to go on with an AI outside this Mac, which then gets what the task read", ai: ask.to };
    case "plan":
      return { permission: "to use this plan in the background", plan: ask.plan };
    case "move":
      return { permission: "to go on with an AI outside this Mac, which would get what the task has read", ai: ask.to };
  }
}

const PAUSES: Record<NonNullable<TaskRow["pausedBy"]>, string> = {
  offline: "the internet or the AI service to answer",
  busy: "the AI service, which has too many requests now",
  away: "a connector or a server that does not answer",
  limit: "this month's spending limit, which is reached: the user can change that in Settings, Limits, or it goes on next month",
};

function waiting(row: TaskRow): Record<string, unknown> {
  if (row.card !== null) return { waits_for: { ...waitsFor(row.card.ask), answer: "only the user can answer, with a button on the task's card" } };
  if (row.status !== "working" || !row.pausedBy) return {};
  return { waits_for: { for: PAUSES[row.pausedBy], ...(row.awayFrom === undefined ? {} : { name: row.awayFrom }), ...(row.retryAt === null ? {} : { next_try: at(row.retryAt) }) } };
}

function filesOf(steps: readonly FileStep[], home: string): Record<string, unknown> {
  const paths = writtenPaths(steps, home);
  const last = paths.slice(-FILES_MAX);
  const [there, gone] = [last.filter((p) => stillThere(p, home)), last.filter((p) => !stillThere(p, home))];
  return {
    ...(there.length === 0 ? {} : { files: there.map(visibleText) }),
    ...(gone.length === 0 ? {} : { files_no_longer_there: gone.map(visibleText) }),
    ...(paths.length > FILES_MAX ? { more_files: paths.length - FILES_MAX } : {}),
  };
}

function textOf(step: Pick<TaskStep, "kind" | "input" | "output">): string {
  if (step.kind === "model") return step.output ?? "";
  return readStepText(step.kind === "user" ? step.input : step.output)?.text ?? "";
}

function partOf(text: string, start: number, what: string): { text: string; note?: string } {
  const shown = text.slice(start, start + PART_CHARS_MAX).replace(/[\uD800-\uDBFF]$/, "");
  const end = start + shown.length;
  if (start > 0 && shown === "") return { text: "", note: `${what} has only ${text.length} characters.` };
  if (end >= text.length) return { text: visibleText(shown) };
  return { text: visibleText(shown), note: `${start === 0 ? "Only the beginning" : "Only a part"}: ${what} goes on. This is up to character ${end} of ${text.length}. Go on with from_character ${end}.` };
}

const TEXT_FIELDS: Record<TaskStep["kind"], { field: string; max: number }> = {
  user: { field: "asked", max: ASK_CHARS_MAX },
  model: { field: "said", max: LINE_CHARS_MAX },
  tool: { field: "got", max: LINE_CHARS_MAX },
};

function didOf(step: TaskStep, max = LINE_CHARS_MAX): Record<string, unknown> {
  const { path, url, query, argv } = readCall(Targets, step) ?? {};
  const target = path ?? url ?? argv?.join(" ") ?? query;
  return {
    n: step.n,
    ...(step.kind === "tool" ? { did: step.name } : {}),
    ...(step.kind !== "tool" || target === undefined ? {} : { with: visibleText(cut(target, max)) }),
    ...(step.status === "done" ? {} : { state: step.status }),
    ...(step.answer === "deny" ? { denied: "the user did not allow it" } : {}),
  };
}

function stepOf(step: TaskStep): Record<string, unknown> {
  const text = textOf(step);
  const { field, max } = TEXT_FIELDS[step.kind];
  return { ...didOf(step), ...(text === "" ? {} : { [field]: visibleText(cut(text, max)) }), ...(text.length > max ? { full_length: text.length } : {}) };
}

function wholeStep(step: TaskStep, start: number): Record<string, unknown> {
  const { text, note } = partOf(textOf(step), start, "This step");
  return { step: { ...didOf(step, PART_CHARS_MAX), [TEXT_FIELDS[step.kind].field]: text }, note: [note, "Read without from_step for the result and the files."].flatMap((n) => n ?? []).join(" ") };
}

export class TaskLookUp {
  constructor(private readonly deps: LookUpDeps) {}

  find({ query, state, skip = 0 }: FindQuery, brief: (task: Task) => Record<string, unknown>): Record<string, unknown> {
    const { store, home } = this.deps;
    const words = wordsOf(query ?? "");
    const states = state === undefined ? TASK_STATUSES : [state];
    const everywhere = words.length === 0 ? undefined : this.matching(store.tasks(TASK_STATUSES, -1), words);
    const asked = everywhere?.filter((t) => states.includes(t.status));
    const found = asked?.length ?? store.count(states);
    const matches = asked?.length === 0 ? everywhere : asked;
    const listed = matches === undefined || matches.length === 0 ? (store.count(states) > 0 ? states : TASK_STATUSES) : undefined;
    const total = listed === undefined ? matches!.length : store.count(listed);
    const page = listed === undefined ? matches!.slice(skip, skip + FOUND_MAX) : store.tasks(listed, FOUND_MAX, skip);
    const made = store.madeBy(page.map((t) => t.id));
    const left = total - skip - page.length;
    return {
      ok: true,
      found,
      ...(found === 0 && total > 0 ? { note: listed === undefined ? OTHER_STATES : `Nothing ${everywhere === undefined ? "is in this state" : "has these words"}. These are the newest of ${total}: look through them, or ask in another way.` } : {}),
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
    const asked = steps.find((s) => s.n === from.step);
    if (asked !== undefined && from.character !== undefined) return wholeStep(asked, from.character);
    const firstShown = Math.max(1, Math.min(from.step ?? steps.length - STEPS_MAX + 1, steps.length));
    const shown = steps.slice(firstShown - 1, firstShown - 1 + STEPS_MAX);
    const later = steps.length - (firstShown - 1) - shown.length;
    const result = task.result === null ? undefined : partOf(task.result, from.character ?? 0, "The result");
    return {
      started: at(task.createdAt),
      ...(task.endedAt === null ? {} : { ended: at(task.endedAt) }),
      ...waiting(this.deps.row(task)),
      ...filesOf(steps, home),
      ...(result === undefined ? {} : { result: result.text }),
      ...(result?.note === undefined ? {} : { note: result.note }),
      steps: shown.map(stepOf),
      ...(firstShown > 1 ? { earlier_steps: firstShown - 1 } : {}),
      ...(later > 0 ? { later_steps: later } : {}),
    };
  }

  private matching(tasks: readonly Task[], words: readonly string[]): Task[] {
    const made = this.deps.store.madeBy(tasks.map((t) => t.id));
    return tasks
      .map((task) => {
        const steps: MadeStep[] = made.get(task.id) ?? [];
        const said = steps.filter((s) => s.kind !== "tool").map(textOf);
        const text = comparable([task.title, task.result ?? "", ...said, ...writtenPaths(steps, this.deps.home)].join("\n"));
        return { task, score: words.filter((w) => text.includes(w)).length };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((m) => m.task);
  }
}
