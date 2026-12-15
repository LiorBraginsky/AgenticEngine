/**
 * Pure path logic of the move kit: map an old repo path to its new path, rewrite relative
 * specifiers, repo-relative path text and glob lists. No file system access.
 */
import { posix } from "node:path";
import { FROZEN_ROOTS, MAPPING, PACKAGE_MOVE, type MapEntry } from "./mapping.js";

export type Mapped = { kind: "same" | "mapped"; path: string } | { kind: "split"; path: string };

/** A repo-relative path without "./", "" for the repo root. Keeps no trailing slash. */
export function norm(p: string): string {
  const n = posix.normalize(p).replace(/\/+$/, "");
  return n === "." ? "" : n.replace(/^\.\//, "");
}

export function under(path: string, root: string): boolean {
  return root === "" || path === root || path.startsWith(`${root}/`);
}

const FILE_EXT = /\.(ts|tsx|js|mjs|cjs|jsx|json)$/;

function stem(p: string): string {
  return p.replace(FILE_EXT, "");
}

/** Folders that are split by the move: proper ancestors of an entry, inside the package. */
function splitDirs(mapping: readonly MapEntry[]): Set<string> {
  const out = new Set<string>();
  for (const e of mapping) {
    let d = posix.dirname(e.from);
    while (d !== PACKAGE_MOVE.from && under(d, PACKAGE_MOVE.from)) {
      out.add(d);
      d = posix.dirname(d);
    }
  }
  return out;
}

export interface PathMapper {
  map(path: string): Mapped;
  /** Every entry, for callers that need the folder roots. */
  entries: readonly MapEntry[];
}

export function createMapper(mapping: readonly MapEntry[] = MAPPING): PathMapper {
  const split = splitDirs(mapping);
  const map = (raw: string): Mapped => {
    const path = norm(raw);
    if (FROZEN_ROOTS.some((r) => under(path, r))) return { kind: "same", path };
    for (const e of mapping) {
      if (under(path, e.from)) return { kind: "mapped", path: e.to + path.slice(e.from.length) };
      // An import names "x.js" for the file x.ts: match file entries by stem.
      if (FILE_EXT.test(e.from) && FILE_EXT.test(path) && stem(path) === stem(e.from)) {
        return { kind: "mapped", path: stem(e.to) + path.slice(stem(path).length) };
      }
    }
    if (path === PACKAGE_MOVE.from) return { kind: "mapped", path: PACKAGE_MOVE.to };
    for (const d of split) if (under(path, d)) return { kind: "split", path };
    if (under(path, PACKAGE_MOVE.from)) return { kind: "mapped", path: PACKAGE_MOVE.to + path.slice(PACKAGE_MOVE.from.length) };
    return { kind: "same", path };
  };
  return { map, entries: mapping };
}

/** The new path of a file that exists before the move (identity when it does not move). */
export function mapFile(mapper: PathMapper, path: string): string {
  const m = mapper.map(path);
  if (m.kind === "split") throw new Error(`${path} is under a split folder but matches no mapping entry`);
  return m.path;
}

/** A relative path from dir to target, "./"-prefixed when `dotted` (import specifiers). */
export function relativeFrom(dir: string, target: string, dotted: boolean): string {
  const r = posix.relative(dir === "" ? "." : dir, target === "" ? "." : target);
  if (r === "") return ".";
  if (!dotted || r.startsWith("../")) return r;
  return `./${r}`;
}

export function isRelativeSpecifier(spec: string): boolean {
  return spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../");
}

export interface Rewrite {
  value: string | null;
  warning?: string;
}

/**
 * A path written relative to `oldDir` (an import specifier or a join() segment), re-expressed
 * relative to `newDir` so that it points at the moved target. null when nothing changes.
 */
export function rewriteRelative(mapper: PathMapper, rel: string, oldDir: string, newDir: string, dotted: boolean): Rewrite {
  const target = norm(posix.join(oldDir, rel));
  const m = mapper.map(target);
  if (m.kind === "split") return { value: null, warning: `"${rel}" points at ${target}, a folder the move splits` };
  if (norm(posix.join(newDir, rel)) === m.path) return { value: null };
  const slash = rel.endsWith("/") && rel.length > 1 ? "/" : "";
  return { value: relativeFrom(newDir, m.path, dotted) + slash };
}

const PATH_CHARS = "[\\w.@*\\-/]";
const WILDCARD = /[*?[{]/;

/**
 * Rewrites every path into the moved package that appears in free text (a string, a comment, a YAML
 * or shell line), whatever leads to the repo root before it. A glob is mapped by its literal folder part.
 */
export function rewriteRepoPaths(mapper: PathMapper, text: string): { text: string; warnings: string[] } {
  const root = PACKAGE_MOVE.from.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  // A "/" before is fine: "../../packages/daemon/x" and "/repo/packages/daemon/x" name the same folder.
  const re = new RegExp(`(?<![\\w.@-])${root}(?:/${PATH_CHARS}*)?(?![\\w@-])`, "g");
  const warnings: string[] = [];
  const out = text.replace(re, (found) => {
    const trail = /\.+$/.exec(found)?.[0] ?? "";
    const body = found.slice(0, found.length - trail.length);
    const segments = body.split("/");
    const firstWild = segments.findIndex((s) => WILDCARD.test(s));
    const literal = (firstWild === -1 ? segments : segments.slice(0, firstWild)).join("/");
    const rest = firstWild === -1 ? "" : `/${segments.slice(firstWild).join("/")}`;
    const m = mapper.map(literal);
    if (m.kind === "split") {
      warnings.push(`"${body}" names ${norm(literal)}, a folder the move splits; left unchanged`);
      return found;
    }
    const slash = rest === "" && body.endsWith("/") && literal.length > 1 ? "/" : "";
    return m.path + slash + rest + trail;
  });
  return { text: out, warnings };
}

/** A glob as a RegExp over repo-relative file paths ("**" any folders, "*" within one segment). */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}(?:/.*)?$`);
}

function matches(globs: readonly string[], base: string, files: readonly string[]): Set<string> {
  const res = globs.map((g) => globToRegExp(norm(posix.join(base, g))));
  return new Set(files.filter((f) => res.some((r) => r.test(f))));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/**
 * Rewrites a list of globs (relative to `base`, the old folder of the config file) so that after
 * the move it matches exactly the moved images of what it matched before. A glob whose literal
 * folder part moves as a whole is mapped; a glob over a split folder or an ancestor of moved
 * folders gets one glob per new root, merged upward while they match nothing extra. Throws when the
 * result does not match exactly the wanted files.
 */
export function rewriteGlobList(mapper: PathMapper, globs: readonly string[], base: string, oldFiles: readonly string[]): string[] {
  const newFiles = oldFiles.map((f) => mapFile(mapper, f));
  const want = new Set([...matches(globs, base, oldFiles)].map((f) => mapFile(mapper, f)));
  const newBase = mapFile(mapper, base);
  const out: string[] = [];
  for (const glob of globs) {
    const hit = [...matches([glob], base, oldFiles)];
    const moved = hit.filter((f) => mapFile(mapper, f) !== f);
    const segs = glob.split("/");
    const firstWild = segs.findIndex((s) => WILDCARD.test(s));
    const literal = norm(posix.join(base, (firstWild === -1 ? segs : segs.slice(0, firstWild)).join("/")));
    const rest = firstWild === -1 ? "" : segs.slice(firstWild).join("/");
    const m = mapper.map(literal);
    if (moved.length === 0 || m.kind === "mapped") {
      const target = m.kind === "split" ? literal : m.path;
      const rel = relativeFrom(newBase, target, false);
      out.push(newBase === base && target === literal ? glob : rest === "" ? rel : rel === "." ? rest : `${rel}/${rest}`);
      continue;
    }
    // The literal part is a split folder or an ancestor of moved folders.
    const covered = matches([glob], newBase, newFiles);
    if (!under(literal, PACKAGE_MOVE.from) || covered.size > 0) out.push(glob);
    const wantHere = new Set(hit.map((f) => mapFile(mapper, f)));
    const last = segs[segs.length - 1] ?? "**";
    const deep = glob.includes("**");
    const roots = new Set<string>();
    for (const f of moved) {
      const to = mapFile(mapper, f);
      if (covered.has(to)) continue;
      const e = mapper.entries.find((x) => under(f, x.from));
      roots.add(!deep || e === undefined || e.to === to ? posix.dirname(to) : e.to);
    }
    const toGlobs = (rs: string[]): string[] => rs.map((r) => `${relativeFrom(newBase, r, false)}/${deep ? "**/" : ""}${last}`);
    out.push(...collapse([...roots].sort(), toGlobs, (gs) => subsetOf(matches(gs, newBase, newFiles), wantHere)));
  }
  const got = matches(out, newBase, newFiles);
  if (!sameSet(got, want)) {
    const missing = [...want].filter((f) => !got.has(f)).slice(0, 5);
    const extra = [...got].filter((f) => !want.has(f)).slice(0, 5);
    throw new Error(`cannot rewrite globs ${JSON.stringify(globs)} in ${base || "."}: missing ${missing.join(", ")}; extra ${extra.join(", ")}`);
  }
  return out;
}

function subsetOf(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return [...a].every((x) => b.has(x));
}

/** Merges sibling roots into their parent while the resulting globs still match only wanted files. */
function collapse(roots: string[], toGlobs: (roots: string[]) => string[], ok: (globs: string[]) => boolean): string[] {
  let current = roots;
  for (;;) {
    let merged = false;
    const parents = [...new Set(current.map((r) => posix.dirname(r)))].sort((a, b) => b.length - a.length);
    for (const parent of parents) {
      if (parent === "." || parent === "") continue;
      const next = [...new Set(current.map((r) => (under(r, parent) ? parent : r)))].sort();
      if (next.length === current.length && next.every((x, i) => x === current[i])) continue;
      if (!ok(toGlobs(next))) continue;
      current = next;
      merged = true;
      break;
    }
    if (!merged) return toGlobs(current);
  }
}
