import type { TaskMode } from "@agentic/contracts";
import { deleteUserFile, listUserFolder, readUserFile, replaceUserFile, userFileFacts, type UserFile } from "@agentic/kernel";
import { createHash } from "node:crypto";
import { z } from "zod";
import { lineDiff } from "./diff.js";
import { allowedFor, fileAllowed } from "./decide.js";
import type { Prepared, Refused } from "./gate.js";
import { allGrants } from "./grants.js";
import { folderShown, foldersStand, placeOf, systemAsksAbout, type Place } from "./places.js";
import { permissionsOf } from "./saved.js";
import type { TaskStep, TaskStore } from "./store.js";
import { readStepText, type StepText } from "./texts.js";
import { BAD_CALL, part, readCall, withFailuresInWords, type TaskTool } from "./tool.js";

export const FILE_BYTES_MAX = 10 * 1024 * 1024;
export const WRITE_CHARS_MAX = 16_000;
const CARD_CHARS_MAX = 8000;

const Offset = z.number().int().nonnegative().optional();
const ReadCall = z.strictObject({ path: z.string(), offset: Offset });
const ResultCall = z.strictObject({ step: z.number().int().positive(), offset: Offset });
const WriteCall = z.union([
  z.strictObject({ path: z.string(), content: z.string(), append: z.boolean().optional() }),
  z.strictObject({ path: z.string(), content: z.string(), find: z.string().min(1) }),
  z.strictObject({ path: z.string(), delete: z.literal(true) }),
]);
type WriteCall = z.infer<typeof WriteCall>;

const READ_ONLY = "This file is marked as read-only.";
const NO_PLACE = { refused: "There is no such place. Give a full path; a link that leads nowhere cannot be used." } as const;
const PROBLEMS: Record<Extract<UserFile, { problem: string }>["problem"], string> = {
  missing: "There is no such file.",
  not_a_file: "This is not a file.",
  too_large: "This file is over 10 MB, too large to open here.",
  moved: "The path changed while the file was being opened. Try again.",
};
const CHANGED = "The file changed after this step was prepared, so nothing was written. Read it again.";
const NOT_TEXT = "This is not a text file.";
const READ_FIRST = "Read the file first, then change it.";
const NOT_OPENED = "[not opened yet]";

const pathField = { type: "string", description: "Full path, or a path that starts with ~/" };
const offsetField = { type: "integer", description: "Where to go on, when an earlier result was cut." };

const sha = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
export const placeId = (place: Place): string => JSON.stringify([place.path, place.exists, place.folders]);

function decoded(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

const cardText = (text: string) => ({ text: text.slice(0, CARD_CHARS_MAX), truncated: text.length > CARD_CHARS_MAX });

function samePlace(raw: string, place: Place, home: string): boolean {
  const now = placeOf(raw, home);
  return now !== undefined && placeId(now) === placeId(place);
}

interface Change {
  place: Place;
  before: string | undefined;
  after: string | undefined;
  mode: number | undefined;
  seen: string | undefined;
  opened: boolean;
  target: string;
}

interface Looking {
  home: string;
  maybeDone: boolean;
  mayOpen: (place: Place) => boolean;
}

async function changeOf(call: WriteCall, { home, maybeDone, mayOpen }: Looking): Promise<Change | Refused> {
  if ("content" in call) {
    if (call.content.length > WRITE_CHARS_MAX) {
      return { refused: `One call writes at most ${WRITE_CHARS_MAX} characters. Write the first part, then add the rest with append.` };
    }
    if (!call.content.isWellFormed() || ("find" in call && !call.find.isWellFormed())) return { refused: "The text has half of a character in it. Send it whole." };
  }
  const place = placeOf(call.path, home);
  if (place === undefined) return NO_PLACE;
  if (place.path.toLowerCase().split("/").includes(".git")) return { refused: "Files of git itself are not written directly. Use git commands." };
  const no = (refused: string): Refused => ({ refused, place });
  if (place.isFolder) return no(PROBLEMS.not_a_file);
  if (place.exists && !mayOpen(place)) return unopenedChange(call, place);
  const file = place.exists ? await readUserFile(place.path, FILE_BYTES_MAX) : undefined;
  if (file !== undefined && "problem" in file) return no(PROBLEMS[file.problem]);
  if (file !== undefined && (file.mode & 0o200) === 0) return no(READ_ONLY);
  const target = sha(JSON.stringify([placeId(place), file === undefined ? null : sha(file.bytes)]));
  const before = file === undefined ? undefined : decoded(file.bytes);
  const change = { place, before, mode: file?.mode, seen: file?.stamp, opened: true, target };
  if ("delete" in call) return file === undefined && !maybeDone ? no(PROBLEMS.missing) : { ...change, after: undefined };
  if ("find" in call) {
    if (file === undefined) return no(PROBLEMS.missing);
    if (before === undefined) return no(NOT_TEXT);
    const at = before.indexOf(call.find);
    if (at === -1) return no("The text to find is not in the file. Read it again and copy the text exactly.");
    if (before.includes(call.find, at + 1)) return no("The text to find is there more than once. Give a longer piece.");
    return { ...change, after: before.slice(0, at) + call.content + before.slice(at + call.find.length) };
  }
  if (call.append !== true) return { ...change, after: call.content };
  if (file !== undefined && before === undefined) return no(NOT_TEXT);
  return { ...change, after: (before ?? "") + call.content };
}

function unopenedChange(call: WriteCall, place: Place): Change | Refused {
  const no = (refused: string): Refused => ({ refused, place });
  const facts = userFileFacts(place.path);
  if (facts === undefined) return no(PROBLEMS.not_a_file);
  if (facts.size > FILE_BYTES_MAX) return no(PROBLEMS.too_large);
  if ((facts.mode & 0o200) === 0) return no(READ_ONLY);
  const change = { place, before: undefined, mode: facts.mode, seen: facts.stamp, opened: false, target: sha(JSON.stringify([placeId(place), facts])) };
  if ("delete" in call) return { ...change, after: undefined };
  return "find" in call || call.append === true ? no(READ_FIRST) : { ...change, after: call.content };
}

export interface FileToolsDeps {
  store: TaskStore;
  home: string;
  mode: () => TaskMode;
}

const folderAllowed = ({ store, mode }: FileToolsDeps, step: TaskStep, place: Place): boolean =>
  mode() === "bypass" || allowedFor(place, allGrants(store.db), store.steps(step.taskId)) !== undefined;

const stillAllowed = (deps: FileToolsDeps, step: TaskStep, place: Place): boolean =>
  foldersStand(place) && (folderAllowed(deps, step, place) || fileAllowed(place, permissionsOf(deps.store.steps(step.taskId))));

function listTool(deps: FileToolsDeps): TaskTool {
  const { home } = deps;
  return {
    def: {
      name: "list_files",
      description: "List one folder: a name on each line, folders end with /. It does not look inside the folders.",
      inputSchema: { type: "object", properties: { path: pathField, offset: offsetField }, required: ["path"] },
    },
    afterCrash: "repeat",
    prepare: (step) => {
      const call = readCall(ReadCall, step);
      if (call === undefined) return BAD_CALL;
      const place = placeOf(call.path, home);
      return place === undefined ? NO_PLACE : { action: { kind: "list", place }, target: placeId(place) };
    },
    run: async (step, { action, maxChars }) => {
      const call = readCall(ReadCall, step);
      if (call === undefined || action.kind !== "list") return { text: BAD_CALL.refused };
      const { place } = action;
      if (!place.isFolder) return { text: place.exists ? "This is not a folder." : "There is no such folder." };
      const entries = await listUserFolder(place.path);
      if (!samePlace(call.path, place, home) || !stillAllowed(deps, step, place)) return { text: PROBLEMS.moved };
      const lines = entries.map((e) => (e.kind === "file" ? `${e.name} (${e.bytes} bytes)` : e.kind === "folder" ? `${e.name}/` : `${e.name} (${e.kind})`));
      return { text: lines.length === 0 ? "The folder is empty." : part(lines.join("\n"), call.offset ?? 0, maxChars) };
    },
  };
}

function readTool(deps: FileToolsDeps): TaskTool {
  const { home } = deps;
  return {
    def: {
      name: "read_file",
      description: "Read a text file.",
      inputSchema: { type: "object", properties: { path: pathField, offset: offsetField }, required: ["path"] },
    },
    afterCrash: "repeat",
    prepare: (step) => {
      const call = readCall(ReadCall, step);
      if (call === undefined) return BAD_CALL;
      const place = placeOf(call.path, home);
      return place === undefined ? NO_PLACE : { action: { kind: "read", place }, target: placeId(place) };
    },
    run: async (step, { action, maxChars }) => {
      const call = readCall(ReadCall, step);
      if (call === undefined || action.kind !== "read") return { text: BAD_CALL.refused };
      if (!samePlace(call.path, action.place, home)) return { text: PROBLEMS.moved };
      const file = await readUserFile(action.place.path, FILE_BYTES_MAX);
      if ("problem" in file) return { text: PROBLEMS[file.problem] };
      if (!samePlace(call.path, action.place, home) || !stillAllowed(deps, step, action.place)) return { text: PROBLEMS.moved };
      const text = decoded(file.bytes);
      if (text === undefined) return { text: NOT_TEXT };
      return { text: text === "" ? "The file is empty." : part(text, call.offset ?? 0, maxChars) };
    },
  };
}

export const didWrite = (output: string): boolean => /^(Saved |Deleted |Done\.$)/.test(output);

function writeTool(deps: FileToolsDeps): TaskTool {
  const { home } = deps;
  const mayOpen = (step: TaskStep) => (place: Place): boolean => !systemAsksAbout(place.path, home) || folderAllowed(deps, step, place);
  const prepare = async (step: TaskStep): Promise<Prepared | Refused> => {
    const call = readCall(WriteCall, step);
    if (call === undefined) return BAD_CALL;
    const change = await changeOf(call, { home, maybeDone: step.status === "started", mayOpen: mayOpen(step) });
    if ("refused" in change) return change;
    const { place, before, after, opened, target } = change;
    const kind = after === undefined ? "delete" : place.exists ? "change" : "create";
    const shownBefore = before ?? (place.exists ? (opened ? "[not a text file]" : NOT_OPENED) : "");
    return {
      action: { kind: "write", place, content: cardText(after ?? ""), diff: cardText(lineDiff(shownBefore, after ?? "")), change: kind },
      target,
    };
  };
  return {
    def: {
      name: "write_file",
      description:
        `Create, change or delete one text file. With content alone the whole file becomes that text; with append the text is added at the end; ` +
        `with find the one place where that text stands is replaced by content. At most ${WRITE_CHARS_MAX} characters in one call.`,
      inputSchema: {
        type: "object",
        properties: {
          path: pathField,
          content: { type: "string" },
          append: { type: "boolean" },
          find: { type: "string", description: "Text that stands in the file exactly once." },
          delete: { type: "boolean", description: "true deletes the file; give only path with it." },
        },
        required: ["path"],
      },
    },
    afterCrash: "check",
    prepare,
    run: async (step, { target, signal }) => {
      const call = readCall(WriteCall, step);
      if (call === undefined) return { text: BAD_CALL.refused };
      const change = await changeOf(call, { home, maybeDone: false, mayOpen: mayOpen(step) });
      if ("refused" in change) return { text: change.refused };
      if (change.target !== target) return { text: CHANGED };
      const { place, mode, seen } = change;
      const { path } = place;
      const allowedNow = (): boolean => stillAllowed(deps, step, place);
      if (signal.aborted || !allowedNow()) return { text: CHANGED };
      if (change.after === undefined) return { text: seen !== undefined && deleteUserFile(path, seen) ? `Deleted ${path}` : CHANGED };
      return { text: (await replaceUserFile(path, change.after, { mode, seen, signal, stillAllowed: allowedNow })) ? `Saved ${path}` : CHANGED };
    },
    finished: async (step) => {
      const call = readCall(WriteCall, step);
      if (call === undefined) return false;
      const change = await changeOf(call, { home, maybeDone: true, mayOpen: () => true });
      if ("refused" in change || "find" in call || ("append" in call && call.append === true)) return false;
      return change.before === change.after && change.place.exists === (change.after !== undefined);
    },
  };
}

function resultTool(store: TaskStore): TaskTool {
  const earlier = (step: TaskStep): { saved: StepText; offset: number } | undefined => {
    const call = readCall(ResultCall, step);
    if (call === undefined || call.step >= step.n) return undefined;
    const source = store.step(step.taskId, call.step);
    const saved = source?.kind === "tool" ? readStepText(source.output) : undefined;
    return saved === undefined ? undefined : { saved, offset: call.offset ?? 0 };
  };
  return {
    def: {
      name: "read_result",
      description: "Read again the result of an earlier step of this task that was hidden to save space.",
      inputSchema: { type: "object", properties: { step: { type: "integer" }, offset: offsetField }, required: ["step"] },
    },
    afterCrash: "repeat",
    prepare: (step) => (earlier(step) === undefined ? { refused: "This task has no earlier step with such a result." } : { action: { kind: "search" }, target: "" }),
    run: async (step, { maxChars }) => {
      const found = earlier(step);
      return { text: found === undefined ? BAD_CALL.refused : part(found.saved.text, found.offset, maxChars) };
    },
  };
}

const PathCall = z.object({ path: z.string() });

export function fileTools(deps: FileToolsDeps): TaskTool[] {
  const opensFolder = (step: TaskStep): string | undefined => {
    const call = readCall(PathCall, step);
    return call === undefined ? undefined : folderShown(call.path, deps.home);
  };
  const opening = [listTool(deps), readTool(deps), writeTool(deps)].map((tool) => ({ ...tool, opensFolder }));
  return [...opening, resultTool(deps.store)].map(withFailuresInWords);
}
