/**
 * The run folder of the verify-engine skill (.claude/skills/verify-engine): where every proof of
 * one verification run goes, and the small records that let a later command find what an earlier
 * one started (state.json, pids.jsonl).
 *
 *   packages/e2e/artifacts/verify/<run id>/          evidence; git-ignored; survives cleanup
 *   packages/e2e/artifacts/verify/current            the id of the newest run
 *   <temp>/verify-engine-<run id>/                   scratch (HOME of this process); removed by cleanup
 *   <temp>/safety-net-*, <temp>/e2e-home-*           each instance's throwaway HOME; recorded in
 *                                                    scratch.jsonl when made; cleanup removes them
 *
 * Platform access goes through @agentic/kernel only (architecture rule R4).
 */
import { join, resolve } from "node:path";
import { ensureDir, pathExists, readText, tempDir, writeFileAtomic } from "@agentic/kernel";

export const REPO_ROOT = resolve(import.meta.dir, "../../../..");
export const VERIFY_ROOT = join(REPO_ROOT, "packages/e2e/artifacts/verify");
const CURRENT = join(VERIFY_ROOT, "current");
/** Every scratch folder of a run starts with this. */
export const SCRATCH_PREFIX = "verify-engine-";
/**
 * The temp-folder prefixes cleanup may remove: this run's scratch, and the throwaway HOMEs the
 * harnesses make (safety-net/harness.ts Installation, harness.ts Engine). Nothing else.
 */
export const REMOVABLE_PREFIXES = [SCRATCH_PREFIX, "safety-net-", "e2e-home-"] as const;

/** The fixed port of the owner's live Engine. Never bound, asked or killed by this helper. */
export const LIVE_ENGINE_PORT = 7777;

export function writeText(path: string, text: string): void {
  writeFileAtomic(path, text, { mode: 0o644, temp: "unique" });
}

export function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson<T>(path: string): T | undefined {
  return pathExists(path) ? (JSON.parse(readText(path)) as T) : undefined;
}

/** A process this run started, recorded the moment it was seen, so cleanup can stop it by pid. */
export interface StartedPid {
  pid: number;
  what: string;
  /** A part of its command line; cleanup kills the pid only while its command still has it. */
  marker: string;
}

export class Run {
  readonly dir: string;
  readonly scratch: string;

  private constructor(readonly id: string, dir?: string) {
    this.scratch = join(tempDir(), `${SCRATCH_PREFIX}${id}`);
    this.dir = dir ?? join(VERIFY_ROOT, id);
  }

  /**
   * A run for one flow driven from a bun test: evidence and scratch both in the temp folder, and
   * `current` left alone, so a test never touches the skill's runs. The caller removes both.
   */
  static throwaway(): Run {
    const run = new Run(`test-${crypto.randomUUID().slice(0, 8)}`);
    const withDir = new Run(run.id, join(run.scratch, "evidence"));
    ensureDir(withDir.scratch, { mode: 0o700 });
    ensureDir(withDir.dir);
    return withDir;
  }

  /** A new run: its evidence folder and its scratch folder, and `current` pointing at it. */
  static create(): Run {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
    const run = new Run(`${stamp}-${crypto.randomUUID().slice(0, 6)}`);
    ensureDir(run.dir);
    ensureDir(run.scratch, { mode: 0o700 });
    writeText(CURRENT, `${run.id}\n`);
    return run;
  }

  /** The newest run, or undefined when no run was made yet. */
  static current(): Run | undefined {
    if (!pathExists(CURRENT)) return undefined;
    const id = readText(CURRENT).trim();
    return /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/.test(id) && pathExists(join(VERIFY_ROOT, id)) ? new Run(id) : undefined;
  }

  /** The current run, or a new one. */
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

  /** The evidence folder of one flow (created). */
  flowDir(flow: string): string {
    const d = join(this.dir, flow);
    ensureDir(d);
    return d;
  }

  recordPid(p: StartedPid): void {
    const before = pathExists(this.pidsPath) ? readText(this.pidsPath) : "";
    writeText(this.pidsPath, `${before}${JSON.stringify(p)}\n`);
  }

  /** A throwaway folder an instance of this run made, recorded the moment it exists. */
  recordScratch(path: string, what: string): void {
    const before = pathExists(this.scratchPath) ? readText(this.scratchPath) : "";
    writeText(this.scratchPath, `${before}${JSON.stringify({ path, what })}\n`);
  }

  /** Every scratch folder of this run: its own scratch, then what was recorded. */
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
      .map((l) => JSON.parse(l) as StartedPid);
  }
}

/** One line on stdout, prefixed, so a reader sees what each command did. */
export function say(line: string): void {
  console.log(`[verify] ${line}`);
}
