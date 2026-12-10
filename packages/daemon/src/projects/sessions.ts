/**
 * Claude Code sessions per project (spec engine-master-agent, slice 1).
 *
 * Engine is the master agent; each project it works on gets its own headless Claude Code worker,
 * keyed by project id. Up to MAX_RUNNING run at once; a worker idle for IDLE_MS is closed (its
 * session id stays in the registry, so the next task continues it). The user never manages them.
 */
import type { ClaudeCodeRunner } from "../bridge/claude-code-tool.js";
import type { Project, ProjectRegistry } from "./registry.js";

/** Most Claude Code processes alive at once. */
export const MAX_RUNNING = 5;
/** A worker with nothing to do for this long is closed. */
export const IDLE_MS = 15 * 60_000;
const REAP_EVERY_MS = 60_000;

/** A worker the pool can run and close (HeadlessClaudeCode satisfies it). */
export interface PooledRunner extends ClaudeCodeRunner {
  readonly lastActivity: number;
  forward(text: string): boolean;
  stop(): void;
}

export type ResumePlan = { sessionId: string; fork: boolean } | undefined;

export interface ProjectSessionsOptions {
  registry: ProjectRegistry;
  /** Builds the worker for a project; `resume`: the session to continue. */
  make: (project: Project, resume: ResumePlan) => PooledRunner;
  /** Whether Claude Code is installed (checked without starting anything). */
  installed: () => { ok: boolean; reason?: string };
  /** The project used when the user names none and none was used yet (Engine's workspace). */
  fallbackProject: () => Project | undefined;
  max?: number;
  idleMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

interface Entry {
  project: Project;
  runner: PooledRunner;
}

export interface ActiveSession {
  project: Project;
  state: ClaudeCodeRunner["state"];
}

export class ProjectSessions {
  private readonly entries = new Map<string, Entry>();
  private stopped = false;
  private currentId: string | undefined;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly max: number;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: ProjectSessionsOptions) {
    this.max = opts.max ?? MAX_RUNNING;
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
    this.timer = setInterval(() => this.reap(), REAP_EVERY_MS);
    // A clean-up timer must never keep the daemon (or a test) alive.
    (this.timer as { unref?: () => void }).unref?.();
  }

  get installed(): { ok: boolean; reason?: string } {
    return this.opts.installed();
  }

  /** The project the user worked on last through Engine, else the fallback. */
  current(): Project | undefined {
    const id = this.currentId;
    return (id ? (this.entries.get(id)?.project ?? this.opts.registry.get(id)) : undefined) ?? this.opts.fallbackProject();
  }

  /** Makes a project the one tasks go to when the user names none. */
  select(projectId: string): void {
    if (this.opts.registry.get(projectId)) this.use(projectId);
  }

  /** The worker for a project. `fresh`: a new Claude Code session instead of continuing. */
  acquire(project: Project, fresh = false): PooledRunner | string {
    if (this.stopped) return "Engine is stopping.";
    const existing = this.entries.get(project.id);
    if (existing && fresh) {
      if (existing.runner.state === "working") return `Claude Code is still working in ${project.name}. Start a new session when it is done.`;
      this.close(project.id);
    } else if (existing) {
      this.use(project.id);
      return existing.runner;
    }
    if (this.entries.size >= this.max && !this.evictOne()) {
      return `${this.max} projects are already working. Wait for one to finish.`;
    }
    const known = project.claudeSession;
    // A session Engine did not start may still be open in the user's terminal: continue a copy.
    const resume: ResumePlan = fresh || !known ? undefined : { sessionId: known.id, fork: !known.byEngine };
    const runner = this.opts.make(project, resume);
    this.entries.set(project.id, { project, runner });
    this.use(project.id);
    this.log(`[projects] worker opened (${this.entries.size} open)`);
    return runner;
  }

  /** Workers that are open now, the busiest first. */
  active(): ActiveSession[] {
    return [...this.entries.values()]
      .map((e) => ({ project: e.project, state: e.runner.state }))
      .sort((a, b) => Number(b.state === "working") - Number(a.state === "working"));
  }

  /** The project of an open worker (kept even if the registry trimmed it). */
  projectOf(projectId: string): Project | undefined {
    return this.entries.get(projectId)?.project;
  }

  /** The open worker of a project, if any. */
  runnerOf(projectId: string): PooledRunner | undefined {
    return this.entries.get(projectId)?.runner;
  }

  /** Closes workers idle longer than IDLE_MS. Returns how many were closed. */
  reap(): number {
    const now = this.now();
    let closed = 0;
    for (const [id, e] of this.entries) {
      if (e.runner.state !== "working" && now - e.runner.lastActivity >= this.idleMs) {
        this.close(id);
        closed++;
      }
    }
    if (closed) this.log(`[projects] closed ${closed} idle worker(s)`);
    return closed;
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.opts.registry.flush();
    for (const id of [...this.entries.keys()]) this.close(id);
  }

  private use(id: string): void {
    this.currentId = id;
    this.opts.registry.touch(id);
  }

  /** Closes the least recently active worker that is not working. */
  private evictOne(): boolean {
    let oldest: [string, Entry] | undefined;
    for (const pair of this.entries) {
      if (pair[1].runner.state === "working") continue;
      if (!oldest || pair[1].runner.lastActivity < oldest[1].runner.lastActivity) oldest = pair;
    }
    if (!oldest) return false;
    this.close(oldest[0]);
    return true;
  }

  private close(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    e.runner.stop();
  }
}
