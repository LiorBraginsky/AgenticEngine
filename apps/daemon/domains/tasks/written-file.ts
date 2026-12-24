import type { TaskReply, TaskRow } from "@agentic/contracts";
import { hostPlatform, runProcess, type Handler } from "@agentic/kernel";
import { extname } from "node:path";
import { refusal } from "./control-routes.js";
import { placeOf } from "./places.js";
import type { TaskStep, TaskStore } from "./store.js";
import { readStepText } from "./texts.js";

const OPEN_TIMEOUT_MS = 4_000;
const PLAIN_TEXT = new Set([".md", ".txt"]);

export interface WrittenFile {
  path: string;
  opens: boolean;
}

export function writtenFile(steps: readonly TaskStep[], home: string): WrittenFile | undefined {
  const paths = new Set<string>();
  for (const step of steps) {
    if (step.name !== "write_file" || step.status !== "done") continue;
    const [, did, path] = /^(Saved|Deleted) (\/.*)$/s.exec(readStepText(step.output)?.text ?? "") ?? [];
    if (path === undefined) continue;
    paths.delete(path);
    if (did === "Saved") paths.add(path);
  }
  for (const path of [...paths].reverse()) {
    const place = placeOf(path, home);
    if (place?.exists === true && !place.isFolder && place.path === path) return { path, opens: PLAIN_TEXT.has(extname(path).toLowerCase()) };
  }
  return undefined;
}

export type OpenWritten = (file: WrittenFile) => Promise<boolean>;

export const openWrittenMacOS: OpenWritten = async ({ path, opens }) => {
  if (hostPlatform() !== "darwin") return false;
  try {
    const { code } = await runProcess(["/usr/bin/open", opens ? "-t" : "-R", path], { stdout: "ignore", timeoutMs: OPEN_TIMEOUT_MS });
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
