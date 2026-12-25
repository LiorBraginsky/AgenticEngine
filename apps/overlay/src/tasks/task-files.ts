import type { TaskRow, TaskViewReply } from "@agentic/contracts";
import type { TasksApi } from "./api.js";

type File = NonNullable<TaskViewReply["file"]>;

const NEWEST_MAX = 10;

export function taskFiles(api: Pick<TasksApi, "view">): (tasks: readonly TaskRow[]) => Promise<ReadonlyMap<string, File>> {
  const known = new Map<string, { endedAt: number | null; file: File | undefined }>();
  return async (tasks) => {
    const newest = tasks.filter((t) => t.status === "done").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)).slice(0, NEWEST_MAX);
    await Promise.all(newest.map(async ({ id, endedAt }) => {
      if (known.get(id)?.endedAt === endedAt) return;
      const loaded = await api.view(id);
      if (loaded.kind !== "unreachable") known.set(id, { endedAt, file: loaded.kind === "ok" ? loaded.reply.file : undefined });
    }));
    return new Map(newest.flatMap(({ id }) => {
      const file = known.get(id)?.file;
      return file === undefined ? [] : [[id, file] as const];
    }));
  };
}
