import { dirname } from "node:path";
import type { TaskAnswer, TaskMode } from "@agentic/contracts";
import { decide, type Action, type Decision, type Grant, type Situation } from "./decide.js";
import type { Folder, Place } from "./places.js";
import { writeAsk, type Given, type SavedAsk } from "./saved.js";
import type { TaskStep } from "./store.js";
import { writeStepText } from "./texts.js";

export const HOME = "/Users/p";
export const DATA = `${HOME}/.engine-data`;
export const DEMO = `${HOME}/demo`;
export const MODES: readonly TaskMode[] = ["manual", "auto", "bypass"];

const inoOf = (path: string): number => [...path].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1_000_003, 7);
export const folderAt = (path: string): Folder => ({ path, ino: inoOf(path) });

function foldersFrom(path: string): Folder[] {
  return dirname(path) === path ? [folderAt(path)] : [folderAt(path), ...foldersFrom(dirname(path))];
}

export const folderPlace = (path: string): Place => ({ path, exists: true, isFolder: true, folders: foldersFrom(path) });
export const filePlace = (path: string, exists = true): Place => ({ path, exists, isFolder: false, folders: foldersFrom(dirname(path)) });

export const grant = (path: string, internet = false): Grant => ({ ...folderAt(path), internet });

const EMPTY = { text: "x", truncated: false };

export const act = {
  search: { kind: "search" },
  open: (url: string): Action => ({ kind: "open", url }),
  list: (path: string): Action => ({ kind: "list", place: folderPlace(path) }),
  read: (path: string): Action => ({ kind: "read", place: filePlace(path) }),
  write: (path: string, change: "create" | "change" | "delete" = "change"): Action => ({
    kind: "write",
    place: filePlace(path, change !== "create"),
    content: EMPTY,
    diff: EMPTY,
    change,
  }),
  command: (cwd: string, internet = false): Action => ({ kind: "command", argv: ["make"], cwd: folderPlace(cwd), internet }),
  connector: (over: Partial<Extract<Action, { kind: "connector" }>> = {}): Action => ({
    kind: "connector",
    connectorId: "c1",
    connector: "Mail",
    tool: "send",
    input: EMPTY,
    choice: null,
    readOnly: false,
    destructive: false,
    local: false,
    ...over,
  }),
  start: (starts: "task" | "message", outsideText: boolean): Action => ({ kind: "start", starts, text: "go", folder: null, outsideText }),
} as const;

const STEP: TaskStep = {
  taskId: "t",
  n: 0,
  kind: "tool",
  status: "done",
  name: null,
  callId: null,
  input: null,
  output: null,
  ask: null,
  askHash: "h",
  answer: null,
  attempts: 1,
  modelRef: null,
  createdAt: 0,
  endedAt: 0,
};

export const past = {
  person: (...urls: string[]): Partial<TaskStep> => ({ kind: "user", askHash: null, input: writeStepText({ text: "brief", urls }) }),
  model: (input: string | null = null): Partial<TaskStep> => ({ kind: "model", askHash: null, input, output: writeStepText({ text: "said" }) }),
  search: (...urls: string[]): Partial<TaskStep> => ({ name: "web_search", output: writeStepText({ text: "found", urls }) }),
  page: (url: string, ...urls: string[]): Partial<TaskStep> => ({ name: "read_page", input: JSON.stringify({ url }), output: writeStepText({ text: "page", urls }) }),
  tool: (name: string, text = ""): Partial<TaskStep> => ({ name, output: writeStepText({ text }) }),
  answered: (ask: SavedAsk["ask"], scope: Folder, answer: TaskAnswer, given: Given[] = []): Partial<TaskStep> => ({
    ask: writeAsk({ ask, answers: [answer], scope, connectorId: null, given }),
    answer,
  }),
};

export function numbered(steps: readonly Partial<TaskStep>[]): TaskStep[] {
  return steps.map((s, i) => ({ ...STEP, ...s, n: i + 1 }));
}

export function situation(steps: readonly Partial<TaskStep>[] = [], grants: readonly Grant[] = []): Situation {
  return { n: steps.length + 1, steps: numbered(steps), grants, around: { home: HOME, dataDir: folderPlace(DATA) } };
}

export function verdict(decision: Decision): string {
  if (decision.do === "run") return "run";
  return decision.do === "refuse" ? `refuse ${decision.why}` : `ask ${decision.ask.kind}: ${decision.answers.join("/")}`;
}

export const verdictOf = (action: Action, mode: TaskMode, steps: readonly Partial<TaskStep>[] = [], grants: readonly Grant[] = []): string =>
  verdict(decide(action, mode, situation(steps, grants)));
