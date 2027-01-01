import { join, isAbsolute } from "node:path";
import { z } from "zod";
import { changedAt, isDirectory, listUserFolder, pathExists, readTextStart } from "@agentic/kernel";

export type ProjectSource = "claude" | "jetbrains" | "git" | "settings" | "engine";

export interface Sighting {
  path: string;
  source: ProjectSource;
  at: number;
  ide?: string;
  session?: { id: string; at: number };
}

export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

export function cleanPath(p: unknown): string | undefined {
  if (typeof p !== "string" || p.length === 0 || p.length > 1024 || !isAbsolute(p)) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(p) || p.split("/").includes("..")) return undefined;
  const trimmed = p.length > 1 ? p.replace(/\/+$/, "") : p;
  return trimmed || "/";
}

async function foldersAndFiles(path: string): Promise<{ folders: string[]; files: string[] }> {
  const entries = await listUserFolder(path).catch(() => []);
  const named = (kind: string): string[] => entries.flatMap((e) => (e.kind === kind ? [e.name] : []));
  return { folders: named("folder"), files: named("file") };
}

export const SESSION_HEAD_BYTES = 64 * 1024;
const MAX_CLAUDE_DIRS = 500;
const CwdLine = z.object({ type: z.enum(["user", "assistant"]), cwd: z.string() }).passthrough();
const MAX_FILES_TRIED = 5;
const MAX_FILES_PER_DIR = 2000;

export async function sessionCwd(file: string): Promise<string | undefined> {
  const head = await readTextStart(file, SESSION_HEAD_BYTES).catch(() => "");
  for (const line of head.split("\n").slice(0, 50)) {
    if (!line.includes('"cwd"')) continue;
    try {
      const parsed = CwdLine.safeParse(JSON.parse(line));
      const cwd = parsed.success ? cleanPath(parsed.data.cwd) : undefined;
      if (cwd) return cwd;
    } catch {
    }
  }
  return undefined;
}

export async function* claudeSightings(claudeDir: string): AsyncGenerator<Sighting> {
  const root = join(claudeDir, "projects");
  for (const dir of (await foldersAndFiles(root)).folders.slice(0, MAX_CLAUDE_DIRS)) {
    const full = join(root, dir);
    const files: { id: string; at: number; file: string }[] = [];
    for (const name of (await foldersAndFiles(full)).files.slice(0, MAX_FILES_PER_DIR)) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -".jsonl".length);
      const file = join(full, name);
      const at = SESSION_ID.test(id) ? changedAt(file) : undefined;
      if (at !== undefined) files.push({ id, at, file });
    }
    files.sort((a, b) => b.at - a.at);
    for (const f of files.slice(0, MAX_FILES_TRIED)) {
      const cwd = await sessionCwd(f.file);
      if (!cwd) continue;
      yield { path: cwd, source: "claude", at: f.at, session: { id: f.id, at: f.at } };
      break;
    }
  }
}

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

const MAX_RECENT_BYTES = 2_000_000;

export async function* jetbrainsSightings(jetbrainsDir: string, home: string): AsyncGenerator<Sighting> {
  for (const dir of (await foldersAndFiles(jetbrainsDir)).folders) {
    const app = jetbrainsApp(dir);
    if (!app) continue;
    const xml = await readTextStart(join(jetbrainsDir, dir, "options", "recentProjects.xml"), MAX_RECENT_BYTES).catch(() => "");
    for (const e of parseRecentProjects(xml, home)) yield { path: e.path, source: "jetbrains", at: e.at, ide: app };
  }
}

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

export async function* gitSightings(home: string, roots: string[] = CODE_ROOTS): AsyncGenerator<Sighting> {
  let visited = 0;
  const seenRoots = new Set<string>();
  async function* walk(dir: string, depth: number): AsyncGenerator<Sighting> {
    if (visited++ > MAX_DIRS_VISITED) return;
    const gitDir = join(dir, ".git");
    if (pathExists(gitDir)) {
      yield { path: dir, source: "git", at: Math.max(changedAt(gitDir) ?? 0, changedAt(join(gitDir, "index")) ?? 0) };
      return;
    }
    if (depth >= GIT_DEPTH) return;
    for (const name of (await foldersAndFiles(dir)).folders) {
      if (!name.startsWith(".") && !SKIP_DIRS.has(name)) yield* walk(join(dir, name), depth + 1);
    }
  }
  for (const r of roots) {
    const dir = join(home, r);
    const key = dir.toLowerCase();
    if (seenRoots.has(key) || !isDirectory(dir)) continue;
    seenRoots.add(key);
    yield* walk(dir, 0);
  }
}

export interface DiscoverOptions {
  home: string;
  claudeDir?: string;
  jetbrainsDir?: string;
  gitRoots?: string[];
}

export async function* discover(o: DiscoverOptions): AsyncGenerator<Sighting> {
  const claudeDir = o.claudeDir ?? join(o.home, ".claude");
  const jetbrainsDir = o.jetbrainsDir ?? join(o.home, "Library", "Application Support", "JetBrains");
  yield* claudeSightings(claudeDir);
  yield* jetbrainsSightings(jetbrainsDir, o.home);
  yield* gitSightings(o.home, o.gitRoots);
}
