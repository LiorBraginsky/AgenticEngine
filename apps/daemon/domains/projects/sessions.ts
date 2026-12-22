import type { ClaudeCodeRunner } from "../bridge/index.js";
import type { Project, ProjectRegistry } from "./registry.js";

export const MAX_RUNNING = 5;
export const IDLE_MS = 15 * 60_000;
const REAP_EVERY_MS = 60_000;

export interface PooledRunner extends ClaudeCodeRunner {
  readonly lastActivity: number;
  forward(text: string): boolean;
  stop(): void;
}

export type ResumePlan = { sessionId: string; fork: boolean } | undefined;

export interface ProjectSessionsOptions {
  registry: ProjectRegistry;
  make: (project: Project, resume: ResumePlan) => PooledRunner;
  installed: () => { ok: boolean; reason?: string };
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
    (this.timer as { unref?: () => void }).unref?.();
  }

  get installed(): { ok: boolean; reason?: string } {
    return this.opts.installed();
  }

  current(): Project | undefined {
    const id = this.currentId;
    return (id ? (this.entries.get(id)?.project ?? this.opts.registry.get(id)) : undefined) ?? this.opts.fallbackProject();
  }

  select(projectId: string): void {
    if (this.opts.registry.get(projectId)) this.use(projectId);
  }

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
    const resume: ResumePlan = fresh || !known ? undefined : { sessionId: known.id, fork: !known.byEngine };
    const runner = this.opts.make(project, resume);
    this.entries.set(project.id, { project, runner });
    this.use(project.id);
    this.log(`[projects] worker opened (${this.entries.size} open)`);
    return runner;
  }

  active(): ActiveSession[] {
    return [...this.entries.values()]
      .map((e) => ({ project: e.project, state: e.runner.state }))
      .sort((a, b) => Number(b.state === "working") - Number(a.state === "working"));
  }

  projectOf(projectId: string): Project | undefined {
    return this.entries.get(projectId)?.project;
  }

  runnerOf(projectId: string): PooledRunner | undefined {
    return this.entries.get(projectId)?.runner;
  }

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
