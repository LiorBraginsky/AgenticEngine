import type { TaskAnswer, TaskAsk, TaskMode } from "@agentic/contracts";
import { dirname } from "node:path";
import { z } from "zod";
import { isKnownAddress, isPrivateHost, pageAddress } from "./addresses.js";
import { inCloudFolder, inDataDir, isClosedFile, isClosedFolder, isUnder, type Place, type Surroundings } from "./places.js";
import { permissionsOf, readAsk, type Given, type Scope } from "./saved.js";
import type { TaskStep } from "./store.js";
import { readStepText } from "./texts.js";

type ExactText = Extract<TaskAsk, { kind: "file" }>["content"];

export type Action =
  | { kind: "search" }
  | { kind: "open"; url: string }
  | { kind: "list"; place: Place }
  | { kind: "read"; place: Place }
  | { kind: "write"; place: Place; content: ExactText; diff: ExactText; change: "create" | "change" | "delete" }
  | { kind: "command"; argv: string[]; cwd: Place; internet: boolean; keepRunning?: true }
  | {
      kind: "connector";
      connectorId: string;
      connector: string;
      tool: string;
      input: ExactText;
      choice: "auto" | "ask" | "off" | null;
      readOnly: boolean;
      destructive: boolean;
      local: boolean;
    }
  | { kind: "start"; starts: "task" | "message"; text: string; folder: string | null; outsideText: boolean };

export interface Grant {
  path: string;
  ino: number;
  internet: boolean;
}

export interface Situation {
  n: number;
  steps: readonly TaskStep[];
  grants: readonly Grant[];
  around: Surroundings;
}

export const REFUSALS = {
  address: "This address is not known. Search for it, or use a link you were given.",
  links: "Too many links from pages were opened after reading private data. Search instead, or use a link the person gave.",
  private: "Local and private addresses are not opened.",
  engine: "Engine's own data folder is closed to tasks.",
  closed: "This folder is closed to tasks: it is a system folder, the whole home folder or a hidden one.",
  off: "The person turned this tool off.",
  denied: "Not done: the person has denied this task access there. Do not ask for it again or for a folder around it. Go on without it and say so; only a new message from the person changes this.",
} as const;
export type RefusalReason = keyof typeof REFUSALS;

export type Decision =
  | { do: "run" }
  | { do: "ask"; ask: TaskAsk; answers: TaskAnswer[]; scope: Scope | null; connectorId: string | null }
  | { do: "refuse"; why: RefusalReason };

export const PAGE_LINKS_AFTER_PRIVATE = 5;
const TOLD_NOTHING_PRIVATE = new Set(["web_search", "read_page", "read_result", "write_file"]);

const RUN: Decision = { do: "run" };
const refuse = (why: RefusalReason): Decision => ({ do: "refuse", why });
const ask = (request: TaskAsk, answers: TaskAnswer[], scope: Scope | null = null, connectorId: string | null = null): Decision => ({
  do: "ask",
  ask: request,
  answers,
  scope,
  connectorId,
});

const coversWork = (scope: Scope, folder: Scope, place: Place): boolean => covers(scope, place) && isUnder(folder.path, scope.path);

const covers = (scope: Scope, place: Place): boolean => place.folders.some((f) => f.path === scope.path && f.ino === scope.ino);

interface Allowed {
  folder: Scope;
  lasting: boolean;
  internet: boolean;
}

function allowedFolder(place: Place, grants: readonly Grant[], given: readonly Given[]): Allowed | undefined {
  const deepest = (scopes: readonly Scope[]): Scope | undefined => scopes.filter((s) => covers(s, place)).sort((a, b) => b.path.length - a.path.length)[0];
  const granted = deepest(grants);
  const folder = granted ?? deepest(given.filter((g) => g.kind === "folder").map((g) => g.scope));
  if (folder === undefined) return undefined;
  const internet = grants.some((g) => g.internet && coversWork(g, folder, place)) || given.some((g) => g.kind === "internet" && coversWork(g.scope, folder, place));
  return { folder: { path: folder.path, ino: folder.ino }, lasting: granted !== undefined, internet };
}

export const allowedFor = (place: Place, grants: readonly Grant[], steps: readonly TaskStep[]): Scope | undefined => allowedFolder(place, grants, permissionsOf(steps))?.folder;

export const fileAllowed = (place: Place, given: readonly Given[]): boolean =>
  given.some((g) => g.kind === "file" && g.scope.path === place.path && g.scope.ino === place.folders[0]?.ino);

export const foldersGiven = (steps: readonly TaskStep[]): string[] => [...new Set(permissionsOf(steps).flatMap((g) => (g.kind === "folder" ? [g.scope.path] : [])))];

const hasRun = (s: TaskStep): boolean => {
  if (s.status === "queued" || s.status === "waiting" || s.answer === "deny") return false;
  return s.kind === "user" || s.askHash !== null;
};

function decideAddress(raw: string, mode: TaskMode, { steps, n }: Situation): Decision {
  const url = pageAddress(raw);
  if (url === undefined) return refuse("address");
  if (isPrivateHost(url.hostname)) return refuse("private");
  if (mode === "bypass") return RUN;
  const before = steps.filter((s) => s.n < n && hasRun(s));
  const urls = (from: readonly TaskStep[], column: "input" | "output"): string[] => from.flatMap((s) => readStepText(s[column])?.urls ?? []);
  const free = [...urls(before.filter((s) => s.kind === "user"), "input"), ...urls(before.filter((s) => s.name === "web_search"), "output")];
  if (isKnownAddress(url, free)) return RUN;
  const pages = before.filter((s) => s.name === "read_page");
  if (!isKnownAddress(url, urls(pages, "output"))) return refuse("address");
  const firstPrivate = before.find((s) => s.kind === "tool" && !TOLD_NOTHING_PRIVATE.has(s.name ?? ""));
  if (firstPrivate === undefined) return RUN;
  const fromPages = pages.filter((s) => {
    const opened = openedAddress(s);
    return s.n > firstPrivate.n && (opened === undefined || !isKnownAddress(opened, free));
  });
  return fromPages.length < PAGE_LINKS_AFTER_PRIVATE ? RUN : refuse("links");
}

const PageCall = z.object({ url: z.string() });

function openedAddress(step: TaskStep): URL | undefined {
  try {
    const call = PageCall.safeParse(JSON.parse(step.input ?? "null"));
    return call.success ? pageAddress(call.data.url) : undefined;
  } catch {
    return undefined;
  }
}

function askFolder(folder: Scope | undefined, home: string): Decision {
  if (folder === undefined || isClosedFolder(folder.path, home)) return refuse("closed");
  return ask({ kind: "folder", path: folder.path, cloud: inCloudFolder(folder.path, home) }, ["deny", "always", "task"], { path: folder.path, ino: folder.ino });
}

function decideRead(place: Place, mode: TaskMode, s: Situation): Decision {
  const { home, dataDir } = s.around;
  if (inDataDir(place, dataDir)) return refuse("engine");
  if (mode === "bypass") return RUN;
  if (place.isFolder ? isClosedFolder(place.path, home) : isClosedFile(place.path, home)) return refuse("closed");
  if (allowedFolder(place, s.grants, permissionsOf(s.steps)) !== undefined) return RUN;
  return askFolder(place.folders[0], home);
}

function decideWrite(action: Extract<Action, { kind: "write" }>, mode: TaskMode, s: Situation): Decision {
  const { place, content, diff, change } = action;
  const { home, dataDir } = s.around;
  if (inDataDir(place, dataDir)) return refuse("engine");
  if (mode === "bypass") return RUN;
  if (isClosedFile(place.path, home)) return refuse("closed");
  const given = permissionsOf(s.steps);
  const parent = place.folders[0];
  if (change !== "delete" && fileAllowed(place, given)) return RUN;
  const allowed = allowedFolder(place, s.grants, given);
  if (allowed === undefined) {
    if (parent?.path !== dirname(place.path) || change === "delete") return askFolder(parent, home);
    const scope = { path: place.path, ino: parent.ino };
    const request: TaskAsk = { kind: "file", path: place.path, exists: place.exists, cloud: inCloudFolder(place.path, home), content };
    return ask(request, isClosedFolder(parent.path, home) ? ["deny", "once"] : ["deny", "always", "once"], scope);
  }
  if (mode === "auto" || given.some((g) => g.kind === "change" && covers(g.scope, place))) return RUN;
  return ask({ kind: "change", path: place.path, folder: allowed.folder.path, action: change, diff }, ["deny", "task", "once"], allowed.folder);
}

function decideCommand({ argv, cwd, internet, keepRunning }: Extract<Action, { kind: "command" }>, mode: TaskMode, s: Situation): Decision {
  const { home, dataDir } = s.around;
  if (inDataDir(cwd, dataDir)) return refuse("engine");
  if (mode === "bypass") return RUN;
  if (isClosedFolder(cwd.path, home)) return refuse("closed");
  const given = permissionsOf(s.steps);
  const allowed = allowedFolder(cwd, s.grants, given);
  if (allowed === undefined) return askFolder(cwd.folders[0], home);
  const { folder, lasting } = allowed;
  const needsInternet = internet && !allowed.internet;
  if (mode === "manual") {
    if (!needsInternet && given.some((g) => g.kind === "command" && coversWork(g.scope, folder, cwd))) return RUN;
    return ask({ kind: "command", argv, folder: folder.path, cwd: cwd.path, internet, ...(keepRunning ? { keepRunning } : {}) }, ["deny", "task", "once"], folder);
  }
  if (!needsInternet) return RUN;
  return ask({ kind: "internet", folder: folder.path, lasting }, ["deny", lasting ? "always" : "task"], folder);
}

function decideConnector(action: Extract<Action, { kind: "connector" }>, mode: TaskMode): Decision {
  const { connectorId, connector, tool, input, choice, readOnly, destructive, local } = action;
  const card = (why: Extract<TaskAsk, { kind: "connector" }>["why"], answers: TaskAnswer[]): Decision =>
    ask({ kind: "connector", connector, tool, input, why }, answers, null, connectorId);
  if (choice === "off") return refuse("off");
  if (choice === "auto") return RUN;
  if (choice === "ask") return card("chosen", ["deny", "once"]);
  if (mode === "bypass" || (readOnly && !destructive)) return RUN;
  if (destructive) return card("destructive", ["deny", "always", "once"]);
  if (local) return card("local", ["deny", "always", "once"]);
  return mode === "manual" ? card("manual", ["deny", "always", "once"]) : RUN;
}

const folderAskedFor = (request: TaskAsk): string | undefined => (request.kind === "folder" ? request.path : request.kind === "file" ? dirname(request.path) : undefined);

export function foldersDenied(steps: readonly TaskStep[]): string[] {
  const wroteAt = Math.max(...steps.map((s) => (s.kind === "user" && s.status === "done" && s.answer !== "deny" ? s.createdAt : -Infinity)));
  return steps.flatMap((s) => {
    const saved = s.answer === "deny" && (s.endedAt ?? s.createdAt) >= wroteAt ? readAsk(s.ask) : undefined;
    return (saved && folderAskedFor(saved.ask)) ?? [];
  });
}

function wasDenied(request: TaskAsk, { n, steps, around }: Situation): boolean {
  const wanted = folderAskedFor(request);
  if (wanted === undefined) return false;
  return foldersDenied(steps.filter((s) => s.n !== n)).some(
    (denied) => wanted === denied || (isUnder(wanted, denied) && !isClosedFolder(denied, around.home)) || (request.kind === "folder" && isUnder(denied, wanted)),
  );
}

export function decide(action: Action, mode: TaskMode, situation: Situation): Decision {
  const decision = decideAlone(action, mode, situation);
  return decision.do === "ask" && wasDenied(decision.ask, situation) ? refuse("denied") : decision;
}

function decideAlone(action: Action, mode: TaskMode, situation: Situation): Decision {
  switch (action.kind) {
    case "search":
      return RUN;
    case "open":
      return decideAddress(action.url, mode, situation);
    case "list":
    case "read":
      return decideRead(action.place, mode, situation);
    case "write":
      return decideWrite(action, mode, situation);
    case "command":
      return decideCommand(action, mode, situation);
    case "connector":
      return decideConnector(action, mode);
    case "start": {
      const { starts, text, folder, outsideText } = action;
      const asks = outsideText && (starts === "task" || mode === "bypass");
      return asks ? ask({ kind: "start", starts, text, folder }, ["deny", "once"]) : RUN;
    }
  }
}
