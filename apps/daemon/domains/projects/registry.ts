import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { ensureDir, isDirectory, pathExists, readText, writeFileAtomic } from "@agentic/kernel";
import { tooBroad } from "../bridge/index.js";
import { cleanPath, SESSION_ID, type ProjectSource, type Sighting } from "./discover.js";

export const PROJECTS_FILENAME = "projects.json";
export const MAX_PROJECTS = 300;
export const REFRESH_MS = 60_000;
const MAX_ENGINE_SESSIONS = 20;
export const WORKSPACE_NAME = "Engine workspace";

const SOURCES = ["claude", "jetbrains", "git", "settings", "engine"] as const;
const Session = z.object({ id: z.string().regex(SESSION_ID), at: z.number().nonnegative(), byEngine: z.boolean() });
const StoredProject = z.object({
  id: z.string().regex(/^[a-f0-9]{12}$/),
  path: z.string().transform((p, ctx) => cleanPath(p) ?? (ctx.addIssue({ code: "custom", message: "bad path" }), z.NEVER)),
  name: z.string().max(80),
  sources: z.array(z.enum(SOURCES)).max(SOURCES.length),
  lastActive: z.number().nonnegative(),
  ide: z.string().max(40).optional(),
  ideAt: z.number().nonnegative().optional(),
  claudeSession: Session.optional(),
  engineSessions: z.array(z.string().regex(SESSION_ID)).max(MAX_ENGINE_SESSIONS).optional(),
  deadSessions: z.array(z.string().regex(SESSION_ID)).max(MAX_ENGINE_SESSIONS).optional(),
});
export type Project = z.infer<typeof StoredProject>;
const StoredFile = z.object({ version: z.literal(1), projects: z.array(z.unknown()).max(MAX_PROJECTS * 2) });

export function projectId(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 12);
}

export function displayName(path: string): string {
  const cleaned = basename(path)
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} ._-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48)
    .trim();
  return cleaned || "project";
}

function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export interface RegistryOptions {
  dataDir: string;
  home: string;
  discover: () => Iterable<Sighting> | AsyncIterable<Sighting>;
  seeds: () => { path: string; source: ProjectSource }[];
  now?: () => number;
  log?: (line: string) => void;
  lookWaitMs?: number;
}

export type FindResult = { ok: true; project: Project } | { ok: false; error: string; candidates: { name: string; id: string }[] };

const KEPT_SOURCES: ProjectSource[] = ["engine", "settings"];
const SAVE_DELAY_MS = 2000;
const LOOK_WAIT_MS = 2000;
export const STILL_LOOKING = "Engine is still looking through the project folders: a macOS window may be asking to open one, and only the user can answer there.";

export class ProjectRegistry {
  private readonly file: string;
  private readonly projects = new Map<string, Project>();
  private refreshedAt = -Infinity;
  private looking = false;
  private stopped = false;
  private knownBefore: ReadonlySet<string> = new Set();
  private lookWait: Promise<void> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: RegistryOptions) {
    this.file = join(opts.dataDir, PROJECTS_FILENAME);
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
    this.load();
  }

  get stillLooking(): boolean {
    return this.looking;
  }

  refresh(force = false): Promise<void> {
    const now = this.now();
    if (!this.looking && (force || now - this.refreshedAt >= REFRESH_MS)) {
      this.refreshedAt = now;
      this.lookWait = this.waitBriefly(this.look());
    }
    return this.lookWait;
  }

  private async look(): Promise<void> {
    this.looking = true;
    this.knownBefore = new Set(this.projects.keys());
    try {
      for (const s of this.opts.seeds()) this.merge({ path: s.path, source: s.source, at: 0 });
      for await (const s of this.opts.discover()) {
        if (this.stopped) return;
        this.merge(s);
      }
    } catch (err) {
      this.log(`[projects] discovery failed: ${(err as Error).message}`);
    } finally {
      this.looking = false;
    }
    if (!this.stopped) this.save();
  }

  private async waitBriefly(work: Promise<void>): Promise<void> {
    const limit = Promise.withResolvers<void>();
    const timer = setTimeout(limit.resolve, this.opts.lookWaitMs ?? LOOK_WAIT_MS);
    try {
      await Promise.race([work, limit.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  list(query?: string, limit = 20): Project[] {
    const q = query ? squash(query) : "";
    return [...this.projects.values()]
      .filter((p) => this.usable(p.path) && (!q || squash(p.name).includes(q)))
      .sort((a, b) => b.lastActive - a.lastActive)
      .slice(0, limit);
  }

  get(id: string): Project | undefined {
    return this.projects.get(id);
  }

  find(ref: string): FindResult {
    const all = this.list(undefined, MAX_PROJECTS);
    const byId = all.find((p) => p.id === ref);
    if (byId) return { ok: true, project: byId };
    const q = squash(ref);
    if (!q) return { ok: false, error: "Say which project.", candidates: [] };
    for (const match of [(p: Project) => p.name.toLowerCase() === ref.trim().toLowerCase(), (p: Project) => squash(p.name) === q, (p: Project) => squash(p.name).includes(q)]) {
      const hits = all.filter(match);
      const sure = !this.looking || (hits.length === 1 && this.knownBefore.has(hits[0]!.id) && squash(hits[0]!.name) === q);
      if (!sure && hits.length > 0) return { ok: false, error: `${STILL_LOOKING} So far this name fits these, and there may be more. Ask the user, then use the id.`, candidates: candidatesOf(hits) };
      if (hits.length === 1) return { ok: true, project: hits[0]! };
      if (hits.length > 1)
        return { ok: false, error: "More than one project matches. Ask the user which one, then use its id.", candidates: candidatesOf(hits) };
    }
    return { ok: false, error: this.looking ? `No project with that name yet. ${STILL_LOOKING}` : "No project with that name. List the projects and ask the user.", candidates: [] };
  }

  ensure(path: string, source: ProjectSource): Project | undefined {
    const clean = cleanPath(path);
    if (!clean) return undefined;
    const id = projectId(clean);
    const known = this.projects.get(id);
    if (known?.sources.includes(source)) return known;
    this.merge({ path: clean, source, at: 0 });
    this.save();
    return this.projects.get(id);
  }

  recordSession(id: string, sessionId: string): void {
    const p = this.projects.get(id);
    if (!p || !SESSION_ID.test(sessionId)) return;
    const at = this.now();
    p.claudeSession = { id: sessionId, at, byEngine: true };
    p.engineSessions = [sessionId, ...(p.engineSessions ?? []).filter((s) => s !== sessionId)].slice(0, MAX_ENGINE_SESSIONS);
    p.lastActive = Math.max(p.lastActive, at);
    this.save();
  }

  forgetSession(id: string, sessionId: string): void {
    const p = this.projects.get(id);
    if (!p || !SESSION_ID.test(sessionId)) return;
    p.deadSessions = [sessionId, ...(p.deadSessions ?? []).filter((s) => s !== sessionId)].slice(0, MAX_ENGINE_SESSIONS);
    if (p.claudeSession?.id === sessionId) delete p.claudeSession;
    this.save();
  }

  touch(id: string): void {
    const p = this.projects.get(id);
    if (!p) return;
    p.lastActive = Math.max(p.lastActive, this.now());
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, SAVE_DELAY_MS);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.flush();
  }

  flush(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.save();
  }

  private usable(path: string): boolean {
    try {
      return isDirectory(path) && !tooBroad(path, this.opts.home);
    } catch {
      return false;
    }
  }

  private merge(s: Sighting): void {
    const path = cleanPath(s.path);
    if (!path) return;
    const id = projectId(path);
    const old = this.projects.get(id);
    const p: Project = old ?? { id, path, name: s.source === "engine" ? WORKSPACE_NAME : displayName(path), sources: [], lastActive: 0 };
    if (!p.sources.includes(s.source)) p.sources.push(s.source);
    p.lastActive = Math.max(p.lastActive, s.at);
    if (s.ide && (!p.ide || s.at >= (p.ideAt ?? 0))) {
      p.ide = s.ide;
      p.ideAt = s.at;
    }
    if (s.session && !(p.deadSessions ?? []).includes(s.session.id)) {
      const known = p.claudeSession;
      if (!known || s.session.at > known.at) {
        p.claudeSession = { id: s.session.id, at: s.session.at, byEngine: (p.engineSessions ?? []).includes(s.session.id) };
      }
    }
    this.projects.set(id, p);
  }

  private load(): void {
    if (!pathExists(this.file)) return;
    try {
      const raw = StoredFile.parse(JSON.parse(readText(this.file)));
      for (const item of raw.projects) {
        const p = StoredProject.safeParse(item);
        if (p.success && p.data.id === projectId(p.data.path)) this.projects.set(p.data.id, { ...p.data, name: p.data.sources.includes("engine") ? WORKSPACE_NAME : displayName(p.data.path) });
      }
    } catch (err) {
      this.log(`[projects] ${PROJECTS_FILENAME} unreadable, starting empty: ${(err as Error).message}`);
    }
  }

  private save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    const kept = [...this.projects.values()].sort((a, b) => keepRank(b) - keepRank(a) || b.lastActive - a.lastActive).slice(0, MAX_PROJECTS);
    if (kept.length < this.projects.size) {
      this.projects.clear();
      for (const p of kept) this.projects.set(p.id, p);
    }
    try {
      ensureDir(dirname(this.file), { mode: 0o700 });
      writeFileAtomic(this.file, `${JSON.stringify({ version: 1, projects: kept }, null, 2)}\n`, { mode: 0o600, temp: "fixed" });
    } catch (err) {
      this.log(`[projects] could not save: ${(err as Error).message}`);
    }
  }
}

const candidatesOf = (hits: Project[]): { name: string; id: string }[] => hits.slice(0, 8).map((p) => ({ name: label(p, hits), id: p.id }));

export function label(p: Project, among: Project[]): string {
  const twins = among.filter((o) => o.name === p.name);
  return twins.length > 1 ? `${p.name} (${displayName(dirname(p.path))})` : p.name;
}

function keepRank(p: Project): number {
  return p.sources.some((s) => KEPT_SOURCES.includes(s)) ? 1 : 0;
}
