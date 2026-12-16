/**
 * Finds the user's projects on this computer (spec engine-master-agent, slice 1).
 *
 * Three read-only sources, each bounded in time and size:
 * - Claude Code's own session store (`~/.claude/projects/<dir>/<session>.jsonl`): which folders
 *   had Claude Code sessions, and the newest session of each. Only a short head of the newest
 *   file is read, for its `cwd`; message text is never kept or logged.
 * - JetBrains IDEs' recent-projects lists (`recentProjects.xml`): folders and which IDE opened them.
 * - git repositories under a few usual code folders (depth 3, `.git` present).
 *
 * Everything read from disk is untrusted: paths must be absolute without `..`, ids match a strict
 * pattern, and names are cleaned before any model sees them (projects/registry.ts).
 */
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent } from "node:fs";
import { join, isAbsolute } from "node:path";
import { z } from "zod";

export type ProjectSource = "claude" | "jetbrains" | "git" | "settings" | "engine";

/** One folder seen by one source. */
export interface Sighting {
  path: string;
  source: ProjectSource;
  /** When the source last saw it in use (ms since epoch), 0 when unknown. */
  at: number;
  /** The IDE app that opened it (JetBrains source), e.g. "WebStorm". */
  ide?: string;
  /** The newest Claude Code session in this folder (claude source). */
  session?: { id: string; at: number };
}

/** A Claude Code session id: also goes back on a command line, so never a flag. */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

/** An absolute path with no `..` part and no control characters. */
export function cleanPath(p: unknown): string | undefined {
  if (typeof p !== "string" || p.length === 0 || p.length > 1024 || !isAbsolute(p)) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(p) || p.split("/").includes("..")) return undefined;
  const trimmed = p.length > 1 ? p.replace(/\/+$/, "") : p;
  return trimmed || "/";
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeReaddir(p: string): Dirent[] {
  try {
    return readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

// ── Claude Code sessions ─────────────────────────────────────────────

/** Bytes read from the head of a session file to find its working folder. */
export const SESSION_HEAD_BYTES = 64 * 1024;
const MAX_CLAUDE_DIRS = 500;
const CwdLine = z.object({ type: z.enum(["user", "assistant"]), cwd: z.string() }).passthrough();
/** Session files tried per folder, newest first, to find one that is a real conversation. */
const MAX_FILES_TRIED = 5;
const MAX_FILES_PER_DIR = 2000;

/**
 * The `cwd` of a Claude Code transcript, from a user or assistant line in its head. A file with
 * neither (a stub such as a lone link record) is not a conversation that can be continued.
 */
export function sessionCwd(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(SESSION_HEAD_BYTES);
    const n = readSync(fd, buf, 0, SESSION_HEAD_BYTES, 0);
    const lines = buf.subarray(0, n).toString("utf8").split("\n");
    for (const line of lines.slice(0, 50)) {
      if (!line.includes('"cwd"')) continue;
      try {
        const parsed = CwdLine.safeParse(JSON.parse(line));
        const cwd = parsed.success ? cleanPath(parsed.data.cwd) : undefined;
        if (cwd) return cwd;
      } catch {
        // a cut or odd line: try the next
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Folders that had Claude Code sessions, with the newest session of each. */
export function claudeSightings(claudeDir: string): Sighting[] {
  const root = join(claudeDir, "projects");
  const out: Sighting[] = [];
  for (const dir of safeReaddir(root).slice(0, MAX_CLAUDE_DIRS)) {
    if (!dir.isDirectory()) continue;
    const full = join(root, dir.name);
    const files: { id: string; at: number; file: string }[] = [];
    for (const f of safeReaddir(full).slice(0, MAX_FILES_PER_DIR)) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const id = f.name.slice(0, -".jsonl".length);
      if (!SESSION_ID.test(id)) continue;
      try {
        files.push({ id, at: statSync(join(full, f.name)).mtimeMs, file: join(full, f.name) });
      } catch {
        // gone meanwhile
      }
    }
    files.sort((a, b) => b.at - a.at);
    for (const f of files.slice(0, MAX_FILES_TRIED)) {
      const cwd = sessionCwd(f.file);
      if (!cwd) continue;
      out.push({ path: cwd, source: "claude", at: f.at, session: { id: f.id, at: f.at } });
      break;
    }
  }
  return out;
}

// ── JetBrains recent projects ───────────────────────────────────────

/** JetBrains config folder prefix → the app name `open -a` takes. */
const JETBRAINS_APPS: [prefix: string, app: string][] = [
  ["WebStorm", "WebStorm"],
  ["IntelliJIdea", "IntelliJ IDEA"],
  ["IdeaIC", "IntelliJ IDEA CE"],
  ["PyCharmCE", "PyCharm CE"],
  ["PyCharm", "PyCharm"],
  ["GoLand", "GoLand"],
  ["PhpStorm", "PhpStorm"],
  ["RustRover", "RustRover"],
  ["CLion", "CLion"],
  ["Rider", "Rider"],
  ["RubyMine", "RubyMine"],
  ["DataGrip", "DataGrip"],
  ["AndroidStudio", "Android Studio"],
];

export function jetbrainsApp(configDirName: string): string | undefined {
  return JETBRAINS_APPS.find(([prefix]) => configDirName.startsWith(prefix))?.[1];
}

const XML_ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };

/** Entries of one recentProjects.xml: path and last activation time. */
export function parseRecentProjects(xml: string, home: string): { path: string; at: number }[] {
  const out: { path: string; at: number }[] = [];
  const parts = xml.slice(0, 2_000_000).split('<entry key="').slice(1, 501);
  for (const part of parts) {
    const end = part.indexOf('"');
    if (end <= 0) continue;
    const raw = part.slice(0, end).replace(/&(amp|lt|gt|quot|apos);/g, (m) => XML_ENTITIES[m] ?? m).replace(/^\$USER_HOME\$/, home);
    const path = cleanPath(raw);
    if (!path) continue;
    const ts = /name="activationTimestamp" value="(\d{1,16})"/.exec(part.slice(0, 4000));
    out.push({ path, at: ts ? Number(ts[1]) : 0 });
  }
  return out;
}

export function jetbrainsSightings(jetbrainsDir: string, home: string): Sighting[] {
  const out: Sighting[] = [];
  for (const d of safeReaddir(jetbrainsDir)) {
    if (!d.isDirectory()) continue;
    const app = jetbrainsApp(d.name);
    if (!app) continue;
    const file = join(jetbrainsDir, d.name, "options", "recentProjects.xml");
    const xml = readCapped(file, 2_000_000);
    if (xml === undefined) continue;
    for (const e of parseRecentProjects(xml, home)) out.push({ path: e.path, source: "jetbrains", at: e.at, ide: app });
  }
  return out;
}

/** A file's text if it is at most `max` bytes (size and text from one open file, no race). */
function readCapped(file: string, max: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    if (fstatSync(fd).size > max) return undefined;
    return readFileSync(fd, "utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// ── git repositories ─────────────────────────────────────────────────

/** Usual code folders under home, scanned for git repositories. */
export const CODE_ROOTS = [
  "WebstormProjects",
  "IdeaProjects",
  "PycharmProjects",
  "GolandProjects",
  "Projects",
  "projects",
  "Developer",
  "code",
  "Code",
  "src",
  "dev",
  "repos",
  "git",
  "GitHub",
  "Documents/GitHub",
];
const GIT_DEPTH = 3;
const MAX_DIRS_VISITED = 4000;
const SKIP_DIRS = new Set(["node_modules", "Library", "vendor", "target", "build", "dist", "Pods"]);

export function gitSightings(home: string, roots: string[] = CODE_ROOTS): Sighting[] {
  const out: Sighting[] = [];
  let visited = 0;
  const seenRoots = new Set<string>();
  const walk = (dir: string, depth: number): void => {
    if (visited++ > MAX_DIRS_VISITED) return;
    const gitDir = join(dir, ".git");
    if (existsSync(gitDir)) {
      let at = 0;
      try {
        // The index changes on most git work; HEAD on checkouts. Either is a fair "last used".
        at = Math.max(statSync(gitDir).mtimeMs, existsSync(join(gitDir, "index")) ? statSync(join(gitDir, "index")).mtimeMs : 0);
      } catch {
        // keep 0
      }
      out.push({ path: dir, source: "git", at });
      return; // a repository's own sub-folders are not separate projects
    }
    if (depth >= GIT_DEPTH) return;
    for (const e of safeReaddir(dir)) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), depth + 1);
    }
  };
  for (const r of roots) {
    const dir = join(home, r);
    // Case-insensitive file systems list "code" and "Code" as one folder.
    const key = dir.toLowerCase();
    if (seenRoots.has(key) || !isDir(dir)) continue;
    seenRoots.add(key);
    walk(dir, 0);
  }
  return out;
}

// ── all sources ──────────────────────────────────────────────────────

export interface DiscoverOptions {
  home: string;
  /** Claude Code's config folder (CLAUDE_CONFIG_DIR, else ~/.claude). */
  claudeDir?: string;
  /** JetBrains config folder (macOS: ~/Library/Application Support/JetBrains). */
  jetbrainsDir?: string;
  gitRoots?: string[];
}

export function discover(o: DiscoverOptions): Sighting[] {
  const claudeDir = o.claudeDir ?? join(o.home, ".claude");
  const jetbrainsDir = o.jetbrainsDir ?? join(o.home, "Library", "Application Support", "JetBrains");
  return [...claudeSightings(claudeDir), ...jetbrainsSightings(jetbrainsDir, o.home), ...gitSightings(o.home, o.gitRoots)];
}
