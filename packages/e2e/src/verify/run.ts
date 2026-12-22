import { join, resolve } from "node:path";
import { ensureDir, pathExists, readText, tempDir, writeFileAtomic } from "@agentic/kernel";
import { z } from "zod";

export const REPO_ROOT = resolve(import.meta.dir, "../../../..");
export const VERIFY_ROOT = join(REPO_ROOT, "packages/e2e/artifacts/verify");
const CURRENT = join(VERIFY_ROOT, "current");
export const SCRATCH_PREFIX = "verify-engine-";
export const REMOVABLE_PREFIXES = [SCRATCH_PREFIX, "safety-net-", "e2e-home-"] as const;

export const LIVE_ENGINE_PORT = 7777;

export function writeText(path: string, text: string): void {
  writeFileAtomic(path, text, { mode: 0o644, temp: "unique" });
}

export function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson<T>(path: string, schema: z.ZodType<T>): T | undefined {
  return pathExists(path) ? schema.parse(JSON.parse(readText(path))) : undefined;
}

const AuthTokenSchema = z.string().trim().regex(/^[0-9a-f]{64}$/, "not a daemon access token");

export function daemonUrl(port: number, path: string): string {
  const origin = `http://127.0.0.1:${port}`;
  const url = path.startsWith("/") ? new URL(`${origin}${path}`) : undefined;
  if (url?.origin !== origin) throw new Error(`not a path on the test daemon: ${path}`);
  return url.href;
}

export function readAuthToken(dataDir: string): string {
  return AuthTokenSchema.parse(readText(join(dataDir, "auth-token")));
}

export const StartedPidSchema = z.object({ pid: z.number().int().positive(), what: z.string(), marker: z.string() });
export type StartedPid = z.infer<typeof StartedPidSchema>;

export class Run {
  readonly dir: string;
  readonly scratch: string;

  private constructor(readonly id: string, dir?: string) {
    this.scratch = join(tempDir(), `${SCRATCH_PREFIX}${id}`);
    this.dir = dir ?? join(VERIFY_ROOT, id);
  }

  static throwaway(): Run {
    const run = new Run(`test-${crypto.randomUUID().slice(0, 8)}`);
    const withDir = new Run(run.id, join(run.scratch, "evidence"));
    ensureDir(withDir.scratch, { mode: 0o700 });
    ensureDir(withDir.dir);
    return withDir;
  }

  static create(): Run {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    const run = new Run(`${stamp}-${crypto.randomUUID().slice(0, 6)}`);
    ensureDir(run.dir);
    ensureDir(run.scratch, { mode: 0o700 });
    writeText(CURRENT, `${run.id}\n`);
    return run;
  }

  static current(): Run | undefined {
    if (!pathExists(CURRENT)) return undefined;
    const id = readText(CURRENT).trim();
    return /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(id) && pathExists(join(VERIFY_ROOT, id)) ? new Run(id) : undefined;
  }

  static currentOrCreate(): Run {
    return Run.current() ?? Run.create();
  }

  get statePath(): string {
    return join(this.dir, "state.json");
  }

  get pidsPath(): string {
    return join(this.dir, "pids.jsonl");
  }

  get scratchPath(): string {
    return join(this.dir, "scratch.jsonl");
  }

  flowDir(flow: string): string {
    const d = join(this.dir, flow);
    ensureDir(d);
    return d;
  }

  recordPid(p: StartedPid): void {
    const before = pathExists(this.pidsPath) ? readText(this.pidsPath) : "";
    writeText(this.pidsPath, `${before}${JSON.stringify(p)}\n`);
  }

  recordScratch(path: string, what: string): void {
    const before = pathExists(this.scratchPath) ? readText(this.scratchPath) : "";
    writeText(this.scratchPath, `${before}${JSON.stringify({ path, what })}\n`);
  }

  scratches(): { path: string; what: string }[] {
    const recorded = pathExists(this.scratchPath)
      ? readText(this.scratchPath)
          .split("\n")
          .filter((l) => l.trim() !== "")
          .map((l) => JSON.parse(l) as { path: string; what: string })
      : [];
    return [{ path: this.scratch, what: "run scratch" }, ...recorded];
  }

  pids(): StartedPid[] {
    if (!pathExists(this.pidsPath)) return [];
    return readText(this.pidsPath)
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => StartedPidSchema.parse(JSON.parse(l)));
  }
}

export function say(line: string): void {
  console.log(`[verify] ${line}`);
}
