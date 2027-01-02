import type { TaskMode, TaskModel, TaskPause, TaskRefusal, TaskRow, TasksReply, TaskStepLine, TaskViewReply, ThinkingLevel } from "@agentic/contracts";
import type { Handler } from "@agentic/kernel";
import { basename } from "node:path";
import { z } from "zod";
import { pageAddress } from "./addresses.js";
import { cardOf, visibleName, visibleText } from "./card.js";
import { didRun } from "./command-tool.js";
import type { ModelClient } from "../models/index.js";
import { didWrite } from "./file-tools.js";
import { refKey } from "./model-answer.js";
import type { MoveConsent } from "./move-consent.js";
import { planCard } from "./plan-consent.js";
import type { Task, TaskStep, TaskStore } from "./store.js";
import { readStepText } from "./texts.js";
import { readCall } from "./tool.js";
import { writtenFile } from "./written-file.js";

export const ENDED_TASKS_MAX = 50;
const OPEN_TASKS_MAX = 500;
export const LINE_CHARS_MAX = 200;
const STEP_CHARS_MAX = 8000;
export const SOURCES_MAX = 50;

export interface AiNames {
  name: string;
  service: string | null;
  local: boolean;
}

export interface ViewRoutesDeps {
  store: TaskStore;
  mode: () => TaskMode;
  pausedBy: (taskId: string) => TaskPause | null;
  awayFrom?: (taskId: string) => string | undefined;
  cost: (taskId: string) => TaskRow["cost"];
  model?: (task: Task) => Pick<ModelClient, "taskPlan" | "ref"> | undefined;
  move?: Pick<MoveConsent, "card">;
  aiNames?: (modelRef: string) => AiNames;
  thinking?: () => ThinkingLevel | undefined;
  thinksSame?: (modelRef: string) => boolean;
}

export const Targets = z.object({
  path: z.string().optional().catch(undefined),
  url: z.string().optional().catch(undefined),
  query: z.string().optional().catch(undefined),
  argv: z.array(z.string()).optional().catch(undefined),
});

export const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).toWellFormed()}…` : text);

function targetOf(step: TaskStep): string | null {
  const { path, url, query, argv } = readCall(Targets, step) ?? {};
  if (path === undefined && url === undefined && query) return visibleText(cut(query, LINE_CHARS_MAX));
  const target = path !== undefined ? basename(path) || path : url !== undefined ? pageAddress(url)?.hostname : argv?.join(" ");
  return target === undefined || target === "" ? null : visibleName(cut(target, LINE_CHARS_MAX));
}

const toolOf = (step: TaskStep): string => visibleName(cut(step.name ?? "", LINE_CHARS_MAX));

function doingOf(task: Task, open: readonly TaskStep[]): TaskRow["doing"] {
  const step = task.status === "working" ? open.find((s) => s.kind === "tool") : undefined;
  return step === undefined ? null : { tool: toolOf(step), target: targetOf(step) };
}

export function lineOf(result: string | null): string | null {
  const line = result?.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l));
  return line === undefined ? null : visibleText(cut(line.trim().replace(/^#+\s+/, "").replaceAll("**", "").replace(/(?<!`)`([^`]+)`(?!`)/g, "$1"), LINE_CHARS_MAX));
}

export function taskModel(deps: Pick<ViewRoutesDeps, "model" | "aiNames">, task: Task): TaskModel | undefined {
  const ref = task.modelRef ?? (isOpen(task) ? modelNow(deps, task) : undefined);
  if (ref === undefined || deps.aiNames === undefined) return undefined;
  return shownModel({ aiNames: deps.aiNames }, ref);
}

export function shownModel(deps: Required<Pick<ViewRoutesDeps, "aiNames">>, ref: string): TaskModel {
  const { name, service, local } = deps.aiNames(ref);
  return { ref, name: visibleName(cut(name, LINE_CHARS_MAX)), service: service === null ? null : visibleName(cut(service, LINE_CHARS_MAX)), local };
}

const isOpen = ({ status }: Task): boolean => status === "working" || status === "waiting";

function modelNow(deps: Pick<ViewRoutesDeps, "model">, task: Task): string | undefined {
  const client = deps.model?.(task);
  return client === undefined ? undefined : refKey(client.ref);
}

export const taskThinking = (deps: Pick<ViewRoutesDeps, "thinking" | "thinksSame">, { thinking }: Task, model: TaskModel): NonNullable<TaskRow["thinking"]> =>
  deps.thinksSame?.(model.ref) === true ? "always_same" : (thinking ?? deps.thinking?.() ?? "quick");

export function taskRow(deps: ViewRoutesDeps, task: Task): TaskRow {
  const { id, status, reason, retryAt, createdAt, updatedAt, endedAt } = task;
  const away = deps.awayFrom?.(id);
  const open = isOpen(task) ? deps.store.openSteps(id) : [];
  const client = status === "waiting" ? deps.model?.(task) : undefined;
  const model = taskModel(deps, task);
  return {
    id,
    title: visibleText(task.title),
    status,
    ...(deps.store.endedNotAllowed(task) ? { notAllowed: true as const } : {}),
    ...(model === undefined ? {} : { model, thinking: taskThinking(deps, task, model) }),
    reason,
    retryAt,
    pausedBy: deps.pausedBy(id),
    ...(away === undefined ? {} : { awayFrom: visibleName(cut(away, LINE_CHARS_MAX)) }),
    doing: doingOf(task, open),
    resultLine: lineOf(task.result),
    cost: deps.cost(id),
    card: status === "waiting" ? cardOf(open) ?? deps.move?.card(task, client) ?? planCard(deps.store, task, client) : null,
    createdAt,
    updatedAt,
    endedAt,
  };
}

function notDone(step: TaskStep): Pick<TaskStepLine, "notDone"> {
  if (step.answer === "deny") return { notDone: "denied" };
  if (step.kind !== "tool" || step.status !== "done") return {};
  const output = readStepText(step.output);
  const failed =
    (step.name === "write_file" && !didWrite(output?.text ?? "")) || (step.name === "run_command" && output !== undefined && !didRun(output.text)) || (step.name === "read_page" && output?.urls === undefined);
  return step.attempts === 0 || failed ? { notDone: "refused" } : {};
}

function stepLine(step: TaskStep): TaskStepLine {
  const said = step.kind === "user" ? readStepText(step.input)?.text : step.kind === "model" ? step.output : null;
  return {
    n: step.n,
    kind: step.kind,
    status: step.status,
    tool: step.kind === "tool" ? toolOf(step) : null,
    target: step.kind === "tool" ? targetOf(step) : null,
    text: said ? visibleText(cut(said, STEP_CHARS_MAX)) : null,
    ...notDone(step),
  };
}

function sourcesOf(steps: readonly TaskStep[]): string[] {
  const opened = steps.filter((s) => s.name === "read_page").flatMap((s) => readStepText(s.output)?.urls?.[0] ?? []);
  const addresses = opened.flatMap((raw) => pageAddress(raw)?.href ?? []);
  return [...new Set(addresses)].slice(0, SOURCES_MAX);
}

export function listRoute(deps: ViewRoutesDeps & { thinkSame?: () => string[] }): Handler {
  return () => {
    const thinkSame = deps.thinkSame?.() ?? [];
    const open = deps.store.tasks(["working", "waiting"], OPEN_TASKS_MAX);
    const failed = deps.store.tasks(["failed"], OPEN_TASKS_MAX);
    const ended = [...failed, ...deps.store.tasks(["done", "stopped"], ENDED_TASKS_MAX)].sort((a, b) => b.updatedAt - a.updatedAt);
    return Response.json({ mode: deps.mode(), tasks: [...open, ...ended].map((t) => taskRow(deps, t)), ...(thinkSame.length === 0 ? {} : { thinkSame }) } satisfies TasksReply);
  };
}

export function viewRoute(deps: ViewRoutesDeps & { home: string }): Handler {
  return (_req, { params }) => {
    const task = deps.store.task(params.id ?? "");
    if (task === undefined) return Response.json({ error: "not_found" } satisfies TaskRefusal, { status: 404 });
    const result = task.result === null ? null : visibleText(task.result);
    const steps = deps.store.steps(task.id);
    const written = writtenFile(steps, deps.home);
    const file = written === undefined ? {} : { file: { name: visibleName(cut(basename(written.path), LINE_CHARS_MAX)), opens: written.opens } };
    return Response.json({ task: taskRow(deps, task), result, steps: steps.map(stepLine), sources: sourcesOf(steps), ...file } satisfies TaskViewReply);
  };
}
