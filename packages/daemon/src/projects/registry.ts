/**
 * The project registry (spec engine-master-agent, slice 1): every project Engine knows, kept in
 * `<dataDir>/projects.json` (0600, atomic writes). Filled from discovery (projects/discover.ts),
 * from the legacy `claudeCode.folder` setting and from Engine's own workspace, and updated as
 * Engine works: which Claude Code session it last used in a project, when it was last active.
 *
 * Stored per project: its folder path, a cleaned display name, which sources saw it, last activity
 * time, an IDE app name and Claude Code session ids. Never file contents or message text.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { tooBroad } from "../bridge/headless.js";
import { cleanPath, SESSION_ID, type ProjectSource, type Sighting } from "./discover.js";

export const PROJECTS_FILENAME = "projects.json";
/** Most projects kept on disk (the least recently active are dropped first). */
export const MAX_PROJECTS = 300;
/** Discovery runs again at most this often (a list call within it uses the last result). */
export const REFRESH_MS = 60_000;
/** Most Engine-started session ids remembered per project. */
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
  /** When that IDE last opened it (the newest IDE wins). */
  ideAt: z.number().nonnegative().optional(),
  claudeSession: Session.optional(),
  engineSessions: z.array(z.string().regex(SESSION_ID)).max(MAX_ENGINE_SESSIONS).optional(),
  /** Sessions that could not be continued: discovery never offers them again. */
  deadSessions: z.array(z.string().regex(SESSION_ID)).max(MAX_ENGINE_SESSIONS).optional(),
});
export type Project = z.infer<typeof StoredProject>;
const StoredFile = z.object({ version: z.literal(1), projects: z.array(z.unknown()).max(MAX_PROJECTS * 2) });

export function projectId(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 12);
}

/**
 * A folder name a model and a voice can use: letters, digits, spaces and . _ - only, at most 48
 * characters. Folder names come from disk (a cloned repo can be named anything), so nothing that
 * reads as markup or a sentence of instructions survives intact.
 */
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

/** Lowercase letters and digits only: "agentic engine" finds "AgenticEngine". */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export interface RegistryOptions {
  dataDir: string;
  home: string;
  /** Runs discovery (injectable for tests). */
  discover: () => Sighting[];
  /** Folders to always include: the legacy settings folder, Engine's workspace. */
  seeds: () => { path: string; source: ProjectSource }[];
  now?: () => number;
  log?: (line: string) => void;
}

export type FindResult = { ok: true; project: Project } | { ok: false; error: string; candidates: { name: string; id: string }[] };

/** Sources the user or Engine itself added: never trimmed away. */
const KEPT_SOURCES: ProjectSource[] = ["engine", "settings"];
/** Touches are saved together at most this often. */
const SAVE_DELAY_MS = 2000;

export class ProjectRegistry {
  private readonly file: string;
  private readonly projects = new Map<string, Project>();
  private refreshedAt = -Infinity;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: RegistryOptions) {
    this.file = join(opts.dataDir, PROJECTS_FILENAME);
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
    this.load();
  }

  /** Runs discovery when the last run is older than REFRESH_MS (or `force`), then saves. */
  refresh(force = false): void {
    const now = this.now();
    if (!force && now - this.refreshedAt < REFRESH_MS) return;
    this.refreshedAt = now;
    let sightings: Sighting[] = [];
    try {
      sightings = this.opts.discover();
    } catch (err) {
      this.log(`[projects] discovery failed: ${(err as Error).message}`);
    }
    for (const s of this.opts.seeds()) sightings.push({ path: s.path, source: s.source, at: 0 });
    for (const s of sightings) this.merge(s);
    this.save();
  }

  /** Projects, most recently active first; `query` keeps those whose name contains it. */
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

  /**
   * The project the user named: an id, an exact name, the same name without spaces or
   * punctuation ("agentic engine"), or a unique part of a name. Ambiguous: the candidates.
   */
  find(ref: string): FindResult {
    const all = this.list(undefined, MAX_PROJECTS);
    const byId = all.find((p) => p.id === ref);
    if (byId) return { ok: true, project: byId };
    const q = squash(ref);
    if (!q) return { ok: false, error: "Say which project.", candidates: [] };
    for (const match of [(p: Project) => p.name.toLowerCase() === ref.trim().toLowerCase(), (p: Project) => squash(p.name) === q, (p: Project) => squash(p.name).includes(q)]) {
      const hits = all.filter(match);
      if (hits.length === 1) return { ok: true, project: hits[0]! };
      if (hits.length > 1)
        return { ok: false, error: "More than one project matches. Ask the user which one, then use its id.", candidates: hits.slice(0, 8).map((p) => ({ name: label(p, hits), id: p.id })) };
    }
    return { ok: false, error: "No project with that name. List the projects and ask the user.", candidates: [] };
  }

  /** The id of the project for a folder (adding it as an Engine-only project if new). */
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

  /** Engine started or resumed a Claude Code session in this project. */
  recordSession(id: string, sessionId: string): void {
    const p = this.projects.get(id);
    if (!p || !SESSION_ID.test(sessionId)) return;
    const at = this.now();
    p.claudeSession = { id: sessionId, at, byEngine: true };
    p.engineSessions = [sessionId, ...(p.engineSessions ?? []).filter((s) => s !== sessionId)].slice(0, MAX_ENGINE_SESSIONS);
    p.lastActive = Math.max(p.lastActive, at);
    this.save();
  }

  /** The session Engine was asked to continue can't be: forget it (the next start is fresh). */
  forgetSession(id: string, sessionId: string): void {
    const p = this.projects.get(id);
    if (!p || !SESSION_ID.test(sessionId)) return;
    p.deadSessions = [sessionId, ...(p.deadSessions ?? []).filter((s) => s !== sessionId)].slice(0, MAX_ENGINE_SESSIONS);
    if (p.claudeSession?.id === sessionId) delete p.claudeSession;
    this.save();
  }

  /** The user worked on this project through Engine just now (saved shortly, with others). */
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

  /** Writes any pending change now (daemon stop). */
  flush(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.save();
  }

  private usable(path: string): boolean {
    try {
      return statSync(path).isDirectory() && !tooBroad(path, this.opts.home);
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
      // A newer session from Claude Code's own store wins unless it is one Engine started.
      if (!known || s.session.at > known.at) {
        p.claudeSession = { id: s.session.id, at: s.session.at, byEngine: (p.engineSessions ?? []).includes(s.session.id) };
      }
    }
    this.projects.set(id, p);
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = StoredFile.parse(JSON.parse(readFileSync(this.file, "utf8")));
      for (const item of raw.projects) {
        const p = StoredProject.safeParse(item);
        // The id is derived from the path: a hand-edited mismatch is dropped, not trusted.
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
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ version: 1, projects: kept }, null, 2)}\n`, { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.file);
    } catch (err) {
      this.log(`[projects] could not save: ${(err as Error).message}`);
    }
  }
}

/** A name told apart from same-named projects by its parent folder. */
export function label(p: Project, among: Project[]): string {
  const twins = among.filter((o) => o.name === p.name);
  return twins.length > 1 ? `${p.name} (${displayName(dirname(p.path))})` : p.name;
}

/** Projects the user or Engine added come first when the list is trimmed. */
function keepRank(p: Project): number {
  return p.sources.some((s) => KEPT_SOURCES.includes(s)) ? 1 : 0;
}
