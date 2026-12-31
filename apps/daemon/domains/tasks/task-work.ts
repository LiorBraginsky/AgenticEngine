import { ensureDir, listFolder, markGroup, pathExists, readText, removeFolder, stopMarkedGroup, writeFileAtomic } from "@agentic/kernel";
import { join } from "node:path";
import { z } from "zod";

const RunMark = z.object({ leader: z.number(), startedAt: z.string() });

export interface Job {
  home: string;
  tmp: string;
  mark: (leader: number) => Promise<void>;
  remove: () => void;
}

const foldersIn = (path: string): string[] => (pathExists(path) ? listFolder(path).flatMap((e) => (e.kind === "folder" ? [join(path, e.name)] : [])) : []);

function noted(what: string, err: unknown): void {
  console.error(`[tasks] ${what}:`, err instanceof Error ? ((err as { code?: string }).code ?? err.name) : "non-Error thrown");
}

function savedMark(folder: string): z.infer<typeof RunMark> | undefined {
  try {
    const file = join(folder, "run.json");
    return pathExists(file) ? RunMark.parse(JSON.parse(readText(file))) : undefined;
  } catch (err) {
    noted("a saved process number cannot be read", err);
    return undefined;
  }
}

function remove(folder: string): void {
  try {
    removeFolder(folder);
  } catch (err) {
    noted("a command's folder could not be removed", err);
  }
}

export class TaskWork {
  private readonly root: string;

  constructor(
    dataDir: string,
    private readonly gitIdentity: () => string | Promise<string>,
  ) {
    this.root = join(dataDir, "task-work");
  }

  async identity(): Promise<string> {
    return this.gitIdentity();
  }

  make(taskId: string, n: number, identity: string): Job {
    const folder = join(this.root, taskId, String(n));
    const [home, tmp] = [join(folder, "home"), join(folder, "tmp")];
    removeFolder(folder);
    for (const path of [home, tmp]) ensureDir(path, { mode: 0o700 });
    writeFileAtomic(join(home, ".gitconfig"), identity, { mode: 0o600, temp: "unique" });
    return {
      home,
      tmp,
      mark: async (leader) => {
        const mark = await markGroup(leader);
        if (mark !== undefined) writeFileAtomic(join(folder, "run.json"), JSON.stringify(mark), { mode: 0o600, temp: "unique" });
      },
      remove: () => remove(folder),
    };
  }

  async clean(): Promise<void> {
    try {
      const marks = foldersIn(this.root).flatMap(foldersIn).map(savedMark);
      await Promise.all(marks.map((mark) => (mark === undefined ? false : stopMarkedGroup(mark))));
      for (const folder of foldersIn(this.root)) remove(folder);
      if (foldersIn(this.root).length === 0) removeFolder(this.root);
    } catch (err) {
      noted("work left by an earlier run could not be removed", err);
    }
  }
}
