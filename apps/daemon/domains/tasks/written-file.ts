import type { TaskReply, TaskRow } from "@agentic/contracts";
import { hostPlatform, runProcess, type Handler } from "@agentic/kernel";
import { extname, normalize } from "node:path";
import { z } from "zod";
import { refusal } from "./control-routes.js";
import { placeOf, type Place } from "./places.js";
import type { TaskStep, TaskStore } from "./store.js";
import { DONE_BEFORE_CRASH, readStepText } from "./texts.js";
import { readCall } from "./tool.js";

const OPEN_TIMEOUT_MS = 4_000;
const PLAIN_TEXT = new Set([".md", ".txt"]);

export interface WrittenFile {
  path: string;
  opens: boolean;
}

export type FileStep = Pick<TaskStep, "name" | "status" | "input" | "output">;

const Call = z.object({ path: z.string(), delete: z.boolean().optional() });

function placeNow(path: string, home: string): Place | undefined {
  try {
    return placeOf(path, home);
  } catch {
    return undefined;
  }
}

function changedBy(step: FileStep, home: string): { path: string; deleted: boolean } | undefined {
  const output = readStepText(step.output)?.text ?? "";
  const [, did, path] = /^(Saved|Deleted) (\/.*)$/s.exec(output) ?? [];
  if (path !== undefined) return { path, deleted: did === "Deleted" };
  const call = output === DONE_BEFORE_CRASH ? readCall(Call, step) : undefined;
  return call === undefined ? undefined : { path: normalize(call.path.replace(/^~(?=\/)/, () => home)), deleted: call.delete === true };
}

export function writtenPaths(steps: readonly FileStep[], home: string): string[] {
  const paths = new Set<string>();
  for (const step of steps) {
    if (step.name !== "write_file" || step.status !== "done") continue;
    const { path, deleted } = changedBy(step, home) ?? {};
    if (path === undefined) continue;
    paths.delete(path);
    if (deleted !== true) paths.add(path);
  }
  return [...paths];
}

export function stillThere(path: string, home: string): boolean {
  const place = placeNow(path, home);
  return place?.exists === true && !place.isFolder && place.path === path;
}

export function writtenFile(steps: readonly TaskStep[], home: string): WrittenFile | undefined {
  for (const path of writtenPaths(steps, home).reverse()) {
    if (stillThere(path, home)) return { path, opens: PLAIN_TEXT.has(extname(path).toLowerCase()) };
  }
  return undefined;
}

export const openCommand = ({ path, opens }: WrittenFile): string[] => ["/usr/bin/open", opens ? "-t" : "-R", path];

export type OpenWritten = (file: WrittenFile) => Promise<boolean>;

export const openWrittenMacOS: OpenWritten = async (file) => {
  if (hostPlatform() !== "darwin") return false;
  try {
    const { code } = await runProcess(openCommand(file), { stdout: "ignore", timeoutMs: OPEN_TIMEOUT_MS });
    return code === 0;
  } catch {
    return false;
  }
};

export interface OpenFileRouteDeps {
  store: TaskStore;
  home: string;
  row: (taskId: string) => TaskRow;
  open: OpenWritten;
}

export function openFileRoute({ store, home, row, open }: OpenFileRouteDeps): Handler {
  return async (_req, { params }) => {
    const id = params.id ?? "";
    if (store.task(id) === undefined) return refusal("not_found");
    const file = writtenFile(store.steps(id), home);
    if (file === undefined) return refusal("no_file");
    return (await open(file)) ? Response.json({ task: row(id) } satisfies TaskReply) : refusal("not_opened");
  };
}
