import type { TaskAnswer, TaskAsk, TaskFailure, TaskMode, TaskModel, TaskRow, TaskStepLine } from "@agentic/contracts";

const HIDDEN_IN_NAME = /(?! )[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const HIDDEN_IN_TEXT = /(?![\n\t\u200D\uFE0F])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const VISIBLE = "\uFFFD";

export const nameText = (s: string): string => s.replace(HIDDEN_IN_NAME, VISIBLE);
export const blockText = (s: string): string => s.replace(HIDDEN_IN_TEXT, VISIBLE);
export const lineText = (s: string): string => blockText(s.replace(/\s+/gu, " ").trim());

export function agoText(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function costText({ usd, unknownCalls }: TaskRow["cost"], ended: boolean): string | undefined {
  if (usd === null) return "cost unknown";
  if (usd === 0) return unknownCalls > 0 ? "cost unknown" : undefined;
  const known = `${usd < 0.01 ? "less than $0.01" : `about $${usd.toFixed(2)}`}${ended ? "" : " so far"}`;
  return unknownCalls > 0 ? `${known}, plus ${unknownCalls} with unknown cost` : known;
}

const baseName = (path: string): string => nameText(path.replace(/\/+$/, "").split("/").at(-1) || path);
const parentOf = (path: string): string => path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
const inHome = (folder: string): boolean => /^\/Users\/(?!Shared\/)[^/]+\/[^/]+\/?$/.test(folder);
const placeOf = (folder: string): string[] => (inHome(folder) ? [] : [`In ${nameText(parentOf(folder))}`]);

function toolName(tool: string, connector: string): string {
  const words = nameText(tool).replace(/[_-]+/g, " ").trim();
  const prefix = `${connector.toLowerCase()} `;
  const own = words.toLowerCase().startsWith(prefix) ? words.slice(prefix.length) : words;
  return own.charAt(0).toUpperCase() + own.slice(1);
}

const CHANGES = { create: "Create", change: "Change", delete: "Delete" } as const;

const SAFE_WORD = /^[\w@%+=:,./-]+$/;
const ESCAPES: Readonly<Record<string, string>> = { "\n": "\\n", "\t": "\\t", "'": "\\'", "\\": "\\\\" };

function wordText(word: string): string {
  if (SAFE_WORD.test(word)) return word;
  return /[\n\t]/.test(word) ? `$'${word.replace(/[\n\t'\\]/g, (c) => ESCAPES[c] ?? c)}'` : `'${word.replaceAll("'", `'\\''`)}'`;
}
const commandText = (argv: readonly string[]): string => argv.map(wordText).join(" ");

function wants(ask: TaskAsk): string {
  switch (ask.kind) {
    case "start": return ask.starts === "task" ? "Wants to start" : "Wants to pass on a message";
    case "file": return "Wants to save a file";
    case "folder": return `Wants to work in ${baseName(ask.path)}`;
    case "internet": return "Wants to use the internet";
    case "connector": return `Wants to use ${nameText(ask.connector)}`;
    case "change": return `Wants to ${CHANGES[ask.action].toLowerCase()} a file`;
    case "command": return "Wants to run a command";
    case "plan": return `Wants to use your ${nameText(ask.plan)} plan`;
    case "move": return `Wants to go on with ${nameText(ask.to)}`;
  }
}

const FAILED: Readonly<Record<TaskFailure, string>> = {
  key: "your AI key was refused",
  credit: "your account needs credit",
  model: "this AI gave no answer Engine could use",
  context: "it got too long for this AI",
  crashing: "the same step kept failing",
  connection: "its AI is no longer connected",
};

function failedWords({ reason, model }: TaskRow): string {
  if (reason === null) return "something went wrong";
  const service = lineText(model?.service ?? "");
  if (service === "") return FAILED[reason];
  if (reason === "key") return `${service} refused the key`;
  if (reason === "credit") return `your ${service} account needs credit`;
  return reason === "connection" ? `${service} is not connected` : FAILED[reason];
}

const MAX_TARGET = 60;

interface ToolWords {
  now: string;
  past: string;
  bare: [now: string, past: string];
}

const TOOLS: Readonly<Record<string, ToolWords>> = {
  web_search: { now: "Searching for", past: "Searched for", bare: ["Searching", "Searched"] },
  read_page: { now: "Reading", past: "Read", bare: ["Reading", "Read a page"] },
  read_file: { now: "Reading", past: "Looked at", bare: ["Reading", "Looked at a file"] },
  list_files: { now: "Looking in", past: "Looked in", bare: ["Looking at files", "Looked at files"] },
  write_file: { now: "Saving", past: "Saved", bare: ["Saving a file", "Saved a file"] },
};

function toolText({ tool, target }: { tool: string; target: string | null }, when: "now" | "past"): string {
  const now = when === "now";
  if (tool === "run_command") return now ? "Running a command" : "Ran a command";
  if (tool === "read_result") return now ? "Working" : "Looked back at its notes";
  const words = TOOLS[tool];
  if (words === undefined) return `${now ? "Using" : "Used"} ${toolName(tool, "")}`;
  const shown = target === null ? "" : lineText(target).slice(0, MAX_TARGET);
  return shown ? `${words[when]} ${shown}` : words.bare[now ? 0 : 1];
}

export function stepText(step: TaskStepLine): string {
  const call = { tool: step.tool ?? "", target: step.target };
  if (step.notDone === "denied") return `Not allowed: ${toolText(call, "now")}`;
  if (step.notDone === "refused") return `Not done: ${toolText(call, "now")}`;
  if (step.status === "done") return toolText(call, "past");
  return step.status === "unknown" ? `Stopped partway: ${toolText(call, "now")}` : toolText(call, "now");
}

const NOT_ALLOWED = "Not allowed";
export const lookOf = (task: TaskRow): TaskRow["status"] | "denied" => (task.notAllowed === true ? "denied" : task.status);
export const endedText = (task: TaskRow, done: string): string => (task.notAllowed === true ? NOT_ALLOWED : done);

const whom = (task: TaskRow): string => task.awayFrom ?? "this task’s AI";

export function lineOf(task: TaskRow): string {
  const withCost = (words: string, ended: boolean): string => [words, costText(task.cost, ended)].filter((s) => s !== undefined).join(" · ");
  switch (task.status) {
    case "waiting": return withCost(task.card === null ? "Waiting for you" : wants(task.card.ask), false);
    case "failed": return `Didn't finish: ${failedWords(task)}`;
    case "done": return withCost(endedText(task, "Ready"), true);
    case "stopped": return withCost("Stopped", true);
    case "working":
      if (task.pausedBy === "offline") return withCost("Paused: no internet", false);
      if (task.pausedBy === "away") return withCost(`Paused: can’t reach ${whom(task)}`, false);
      if (task.pausedBy === "limit") return withCost("Paused: this month’s limit is reached", false);
      if (task.pausedBy === "busy") return withCost("Paused: the AI is busy", false);
      if (task.pausedBy === "files") return withCost(`Paused: waiting for macOS to open ${task.awayFrom ?? "a folder"}`, false);
      return withCost(task.retryAt === null ? (task.doing === null ? "Working" : toolText(task.doing, "now")) : "Paused: trying again soon", false);
  }
}

interface ShownText {
  text: string;
  truncated: boolean;
}

export interface CardWords {
  title: string;
  lines: string[];
  code?: ShownText;
  folded?: ShownText;
  forTask: boolean;
  notes: string[];
}

const modelText = ({ name, service, local }: TaskModel): string => nameText(`${name}${local ? " on this Mac" : service === null ? "" : ` from ${service}`}`);

const OTHERS_SEE = "Others may see files saved here.";

export function cardWords(ask: TaskAsk, answers: readonly TaskAnswer[], mode: TaskMode, model?: TaskModel): CardWords {
  const always = answers.includes("always");
  const unasked = mode === "manual" ? "" : ", without asking";
  switch (ask.kind) {
    case "start":
      return {
        title: ask.starts === "task" ? "Do this in the background?" : "Add this to the task?",
        lines: [...(model === undefined ? [] : [`With ${modelText(model)}`]), ...(ask.folder === null ? [] : [`In ${nameText(ask.folder)}`])],
        code: { text: blockText(ask.text), truncated: false },
        forTask: ask.starts === "message",
        notes: [
          ask.starts === "task" && model?.local === false
            ? "Please check it. Engine asks after it has read a web page or mail, or before a task goes to an AI outside this Mac."
            : "This came up after Engine read a web page or mail, so please check it.",
        ],
      };
    case "file": {
      const folder = parentOf(ask.path);
      return {
        title: `Save a file to ${baseName(folder)}?`,
        lines: [baseName(ask.path), ...placeOf(folder), ...(ask.exists ? ["This file is already there. Its text will be replaced."] : [])],
        folded: { text: blockText(ask.content.text), truncated: ask.content.truncated },
        forTask: true,
        notes: [
          ...(ask.cloud ? [OTHERS_SEE] : []),
          ...(always ? [`“Always allow” lets tasks read, change and delete anything in ${baseName(folder)} and run commands there${unasked}.`] : []),
        ],
      };
    }
    case "folder":
      return {
        title: `Let this task work in ${baseName(ask.path)}?`,
        lines: placeOf(ask.path),
        forTask: true,
        notes: [
          "It can read, change and delete anything there and run commands. Engine keeps no copy.",
          ...(always ? [`“Always allow” lets every later task do the same in ${baseName(ask.path)}${unasked}.`] : []),
          ...(mode === "manual" ? ["In Manual, each change and command still asks."] : []),
          ...(ask.cloud ? [OTHERS_SEE] : []),
        ],
      };
    case "internet":
      return {
        title: `Let commands in ${baseName(ask.folder)} use the internet?`,
        lines: placeOf(ask.folder),
        forTask: true,
        notes: ["They could send out this folder and anything else this task can read.", ...(ask.lasting ? ["Engine remembers this for the folder."] : [])],
      };
    case "connector":
      return {
        title: `${toolName(ask.tool, ask.connector)} in ${nameText(ask.connector)}?`,
        lines: [],
        code: { text: blockText(ask.input.text), truncated: ask.input.truncated },
        forTask: true,
        notes: always ? ["“Always allow” lets Engine use this tool without asking, in tasks and in conversations."] : [],
      };
    case "change":
      return {
        title: `${CHANGES[ask.action]} a file in ${baseName(ask.folder)}?`,
        lines: [nameText(ask.path.startsWith(`${ask.folder}/`) ? ask.path.slice(ask.folder.length + 1) : ask.path), ...placeOf(ask.folder)],
        code: { text: blockText(ask.diff.text), truncated: ask.diff.truncated },
        forTask: true,
        notes: [],
      };
    case "command":
      return {
        title: `Run a command in ${baseName(ask.folder)}?`,
        lines: [...placeOf(ask.folder), ...(ask.cwd === ask.folder ? [] : [`Runs in ${nameText(ask.cwd)}`])],
        code: { text: nameText(commandText(ask.argv)), truncated: false },
        forTask: true,
        notes: [
          ...(ask.keepRunning ? ["It keeps running until the task ends or you stop it."] : []),
          ...(ask.internet ? ["It can use the internet and could send out this folder and anything else this task can read."] : []),
        ],
      };
    case "plan":
      return { title: `Let tasks use your ${nameText(ask.plan)} plan in the background?`, lines: [], forTask: false, notes: [] };
    case "move":
      return {
        title: `Go on with ${nameText(ask.to)}?`,
        lines: [],
        forTask: true,
        notes: ["This task used a model on this Mac. Now what it has read, files included, would leave the Mac.", "To keep it here, choose the local model again in Settings."],
      };
  }
}

export const canWait = (ask: TaskAsk): boolean => ask.kind === "plan" || ask.kind === "move";

const ORDER: readonly TaskAnswer[] = ["deny", "always", "task", "once"];
const LABELS: Readonly<Record<TaskAnswer, string>> = { deny: "Deny", always: "Always allow", task: "Allow for this task", once: "Allow once" };

export function answerButtons(ask: TaskAsk, answers: readonly TaskAnswer[]): { answer: TaskAnswer; label: string }[] {
  const label = (answer: TaskAnswer): string => {
    if (ask.kind === "start") {
      const verb = ask.starts === "task" ? "start" : "add";
      return answer === "deny" ? `Don’t ${verb}` : verb.charAt(0).toUpperCase() + verb.slice(1);
    }
    if (canWait(ask)) return answer === "deny" ? "Not now" : "Allow";
    if (ask.kind === "internet" && answer !== "deny") return "Allow";
    return LABELS[answer];
  };
  return ORDER.filter((a) => answers.includes(a)).map((answer) => ({ answer, label: label(answer) }));
}

const HELP: Readonly<Record<TaskFailure, string>> = {
  key: "Your AI key was refused. Check it in Settings, then continue.",
  credit: "Your account needs credit. Add credit with your provider, then continue.",
  model: "This AI gave no answer Engine could use. Continue, or try another AI.",
  context: "This task got too long for this AI. Try another AI.",
  crashing: "The same step kept failing. Continue to try it again.",
  connection: "This task’s AI is no longer connected. Connect it in Settings, or try another AI.",
};

function failedHelp({ reason, model }: TaskRow): string {
  if (reason === null) return "Something went wrong. Continue to try again.";
  const service = lineText(model?.service ?? "");
  if (service === "") return HELP[reason];
  if (reason === "key") return `${service} refused the key. Check it in Settings, then continue, or try another AI.`;
  if (reason === "credit") return `Your ${service} account needs credit. Add credit there, then continue, or try another AI.`;
  return reason === "connection" ? `${service} is not connected. Connect it in Settings, or try another AI.` : HELP[reason];
}

export const fileWords = (opens: boolean): string => (opens ? "Open file" : "Show in Finder");

export function helpText(task: TaskRow): string | undefined {
  if (task.status === "failed") return failedHelp(task);
  if (task.status !== "working") return undefined;
  if (task.pausedBy === "offline") return "No internet. It goes on by itself when you are back online.";
  if (task.pausedBy === "away") return `Can’t reach ${whom(task)}. Engine tries again by itself.`;
  if (task.pausedBy === "limit") return "This month’s limit is reached. Raise it or let it go on in Settings, Spending.";
  if (task.pausedBy === "busy") return "The AI is busy. The task goes on by itself.";
  if (task.pausedBy === "files") return `macOS has not opened ${task.awayFrom ?? "a folder"} for Engine yet. If a macOS window asks about it, answer there, and the task goes on by itself.`;
  return task.retryAt === null ? undefined : "The AI did not answer. Engine tries again by itself.";
}

export function stateText(task: TaskRow, now: number): string {
  const paused = task.retryAt !== null || (task.pausedBy ?? null) !== null;
  const words = { waiting: "Needs you", failed: "Didn’t finish", working: paused ? "Paused" : "Working", done: endedText(task, "Done"), stopped: "Stopped" }[task.status];
  const ended = task.status !== "working" && task.status !== "waiting";
  return [words, task.status === "done" ? undefined : agoText(task.endedAt ?? task.updatedAt, now), costText(task.cost, ended)].filter((s) => s !== undefined).join(" · ");
}
