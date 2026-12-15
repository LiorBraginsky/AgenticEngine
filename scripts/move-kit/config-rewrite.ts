/**
 * Rewrites the config files that hold path lists: tsconfig include/exclude, ESLint files/ignores,
 * the architecture layout and baseline, package.json workspaces, and free text (YAML, shell, lock).
 * Pure: text in, text out.
 */
import { posix } from "node:path";
import ts from "typescript";
import { BASELINE_FILE, LAYOUT_FILE, NEW_DOMAIN_ROOT, PACKAGE_MOVE } from "./mapping.js";
import { globToRegExp, mapFile, norm, rewriteGlobList, rewriteRelative, rewriteRepoPaths, type PathMapper } from "./paths.js";
import { applyEdits, parse, rewriteSource, type Edit, type FileResult } from "./source-rewrite.js";

/** Replaces each string array found by `pick` with its rewritten glob list. */
function rewriteArrays(sf: ts.SourceFile, pick: (prop: string) => boolean, rewrite: (globs: string[]) => string[]): Edit[] {
  const edits: Edit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isArrayLiteralExpression(node.initializer)) {
      const name = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : "";
      const els = node.initializer.elements;
      if (pick(name) && els.length > 0 && els.every(ts.isStringLiteral)) {
        const before = els.map((e) => (e as ts.StringLiteral).text);
        const after = rewrite(before);
        if (after.join("\n") !== before.join("\n")) {
          edits.push({ start: els[0]!.getStart(sf), end: els[els.length - 1]!.getEnd(), text: after.map((g) => JSON.stringify(g)).join(", ") });
        }
        return;
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return edits;
}

/** A tsconfig: include/exclude/files globs relative to its folder, and a relative "extends". */
export function rewriteTsconfig(mapper: PathMapper, oldPath: string, text: string, oldFiles: readonly string[]): FileResult {
  const sf = ts.parseJsonText(oldPath, text);
  const base = posix.dirname(oldPath) === "." ? "" : posix.dirname(oldPath);
  const newBase = mapFile(mapper, base);
  const edits = rewriteArrays(sf, (p) => p === "include" || p === "exclude" || p === "files", (globs) => rewriteGlobList(mapper, globs, base, oldFiles));
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.initializer) && ts.isStringLiteral(node.name) && node.name.text === "extends") {
      const r = rewriteRelative(mapper, node.initializer.text, base, newBase, false);
      if (r.value !== null) edits.push({ start: node.initializer.getStart(sf) + 1, end: node.initializer.getEnd() - 1, text: r.value });
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return { text: applyEdits(text, edits), warnings: [] };
}

/** eslint.config.js: files/ignores glob lists (repo-relative), then every other string and comment. */
export function rewriteEslintConfig(mapper: PathMapper, oldPath: string, text: string, oldFiles: readonly string[]): FileResult {
  const sf = parse(oldPath, text);
  const edits = rewriteArrays(sf, (p) => p === "files" || p === "ignores", (globs) => rewriteGlobList(mapper, globs, "", oldFiles));
  const first = applyEdits(text, edits);
  return rewriteSource(mapper, oldPath, oldPath, first);
}

/**
 * Stage 2 keeps every domain name: each domain folder (and each listed non-domain folder) must map to
 * the folder of the same name directly under the new domain root. Throws for a mapping that groups,
 * renames or splits one, since layout.ts and the baseline would then name other folders.
 */
export function assertFlatLayout(mapper: PathMapper, oldRoot: string, names: readonly string[]): void {
  for (const name of names) {
    const to = mapFile(mapper, `${oldRoot}/${name}`);
    if (to !== `${NEW_DOMAIN_ROOT}/${name}`) throw new Error(`layout.ts: ${oldRoot}/${name} maps to ${to}, not ${NEW_DOMAIN_ROOT}/${name}; the kit keeps domain names and adds no grouping`);
  }
}

function stringArray(node: ts.Expression): string[] | null {
  if (!ts.isArrayLiteralExpression(node) || !node.elements.every(ts.isStringLiteral)) return null;
  return node.elements.map((e) => (e as ts.StringLiteral).text);
}

/**
 * layout.ts: daemonRoot becomes the new domain root; domains and nonDomains stay exactly as they are
 * (same names, nothing added); every other path by the text rule.
 */
export function rewriteLayout(mapper: PathMapper, text: string): FileResult {
  const sf = parse(LAYOUT_FILE, text);
  const props = new Map<string, ts.PropertyAssignment>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "layout" && node.initializer !== undefined && ts.isObjectLiteralExpression(node.initializer)) {
      for (const p of node.initializer.properties) if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) props.set(p.name.text, p);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  const root = props.get("daemonRoot")?.initializer;
  const domains = props.get("domains")?.initializer;
  const nonDomains = props.get("nonDomains")?.initializer;
  if (root === undefined || !ts.isStringLiteral(root) || domains === undefined || nonDomains === undefined) throw new Error("layout.ts: daemonRoot, domains or nonDomains not found");
  const oldDomains = stringArray(domains);
  const oldNon = stringArray(nonDomains);
  if (oldDomains === null || oldNon === null) throw new Error("layout.ts: domains and nonDomains must be string arrays");
  assertFlatLayout(mapper, root.text, [...oldDomains, ...oldNon]);
  const edits: Edit[] = [{ start: root.getStart(sf), end: root.getEnd(), text: JSON.stringify(NEW_DOMAIN_ROOT) }];
  // Every other string (daemonPackage, allowedDocs, ...) and comment by the repo-path rule.
  const rest = rewriteSource(mapper, LAYOUT_FILE, LAYOUT_FILE, text);
  const restEdits = diffAsEdits(text, rest.text, edits);
  return { text: applyEdits(text, [...edits, ...restEdits]), warnings: rest.warnings.filter((w) => !w.includes(root.text)) };
}

/** Edits that turn a into b, outside the given ranges (both texts differ only in replaced tokens). */
function diffAsEdits(a: string, b: string, skip: readonly Edit[]): Edit[] {
  if (a === b) return [];
  const sa = parse("a.ts", a);
  const sb = parse("b.ts", b);
  const leaves = (sf: ts.SourceFile): ts.Node[] => {
    const out: ts.Node[] = [];
    const v = (n: ts.Node): void => {
      const kids = n.getChildren(sf);
      if (kids.length === 0) out.push(n);
      else kids.forEach(v);
    };
    v(sf);
    return out;
  };
  const la = leaves(sa);
  const lb = leaves(sb);
  if (la.length !== lb.length) throw new Error("layout.ts: the path rewrite changed the token count");
  const out: Edit[] = [];
  la.forEach((n, i) => {
    const m = lb[i]!;
    const start = n.getStart(sa);
    if (n.getText(sa) === m.getText(sb) || skip.some((s) => start >= s.start && start < s.end)) return;
    out.push({ start, end: n.getEnd(), text: m.getText(sb) });
  });
  return out;
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** baseline.json: every path through the mapping, lists re-sorted. R2 holds domain names, which the move keeps. */
export function rewriteBaselineValue(mapper: PathMapper, baseline: Record<string, Json>): Record<string, Json> {
  const file = (p: string): string => mapFile(mapper, p);
  const edge = (k: string): string => k.split(" -> ").map(file).join(" -> ");
  const firstWord = (k: string): string => {
    const space = k.indexOf(" ");
    return space === -1 ? file(k) : `${file(k.slice(0, space))}${k.slice(space)}`;
  };
  const prefixed = (k: string): string => {
    const space = k.indexOf(" ");
    return `${k.slice(0, space)} ${file(k.slice(space + 1))}`;
  };
  const list = (v: Json | undefined, f: (k: string) => string): string[] => {
    if (!Array.isArray(v)) throw new Error("baseline.json: expected a list");
    return v.map((k) => f(String(k))).sort();
  };
  const record = (v: Json | undefined, f: (k: string) => string): Record<string, Json> => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("baseline.json: expected an object");
    return Object.fromEntries(Object.entries(v).map(([k, n]): [string, Json] => [f(k), n]).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  };
  const object = (v: Json | undefined): Record<string, Json> => {
    if (v === null || typeof v !== "object" || Array.isArray(v) || v === undefined) throw new Error("baseline.json: expected an object");
    return v;
  };
  const out: Record<string, Json> = {};
  for (const [rule, value] of Object.entries(baseline)) {
    if (rule === "R1" || rule === "R3" || rule === "R9") out[rule] = list(value, edge);
    else if (rule === "R4") out[rule] = Object.fromEntries(Object.entries(object(value)).map(([kind, files]): [string, Json] => [kind, list(files, file)]));
    else if (rule === "R5") out[rule] = record(value, file);
    else if (rule === "R6") out[rule] = { outside: list(object(value).outside, file), lines: record(object(value).lines, file) };
    else if (rule === "R8") out[rule] = list(value, firstWord);
    else if (rule === "R10") out[rule] = list(value, prefixed);
    else out[rule] = value;
  }
  return out;
}

/** Entry count per rule (R4 per kind, R5 and R6.lines by key), to prove the rewrite added nothing. R7 holds counts, not entries. */
export function baselineCounts(baseline: Record<string, Json>): Record<string, number> {
  const size = (v: Json | undefined): number => (Array.isArray(v) ? new Set(v).size : v !== null && typeof v === "object" && v !== undefined ? Object.keys(v).length : 0);
  const out: Record<string, number> = {};
  for (const [rule, value] of Object.entries(baseline)) {
    if (rule === "R7") continue;
    if (rule === "R4" || rule === "R6") {
      if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`baseline.json: bad ${rule}`);
      for (const [k, v] of Object.entries(value)) out[`${rule}.${k}`] = size(v);
    } else out[rule] = size(value);
  }
  return out;
}

export function rewriteBaseline(mapper: PathMapper, text: string): FileResult {
  const value = JSON.parse(text) as Record<string, Json>;
  if (`${JSON.stringify(value, null, 2)}\n` !== text) throw new Error(`${BASELINE_FILE} is not in JSON.stringify(_, null, 2) form; the kit would reformat it`);
  const next = rewriteBaselineValue(mapper, value);
  const before = baselineCounts(value);
  const after = baselineCounts(next);
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] !== after[k]) throw new Error(`baseline.json: ${k} has ${before[k]} entries before and ${after[k]} after the rewrite`);
  }
  return { text: `${JSON.stringify(next, null, 2)}\n`, warnings: [] };
}

/** package.json: scripts by the text rule; workspaces must still cover the moved package. */
export function rewriteRootPackageJson(mapper: PathMapper, text: string): FileResult {
  const value = JSON.parse(text) as { workspaces?: string[] };
  const pkgJson = `${PACKAGE_MOVE.to}/package.json`;
  const covered = (value.workspaces ?? []).some((w) => globToRegExp(`${norm(w)}/package.json`).test(pkgJson));
  if (!covered) throw new Error(`package.json workspaces do not cover ${PACKAGE_MOVE.to}; the kit does not add workspaces`);
  return rewriteRepoPaths(mapper, text);
}

const LOCK_WORKSPACES = '  "workspaces": {';
const LOCK_WORKSPACE_KEY = /^ {4}"([^"]*)": \{$/;

/**
 * bun.lock: paths by the text rule, then the "workspaces" entries re-sorted by key, the order bun
 * install writes them in, so that bun install after the move leaves the file as the kit wrote it.
 */
export function rewriteBunLock(mapper: PathMapper, text: string): FileResult {
  const r = rewriteRepoPaths(mapper, text);
  const lines = r.text.split("\n");
  const start = lines.indexOf(LOCK_WORKSPACES);
  const end = lines.indexOf("  },", start);
  if (start === -1 || end === -1) throw new Error("bun.lock: no workspaces section at two-space indent");
  const blocks: { key: string; lines: string[] }[] = [];
  for (const line of lines.slice(start + 1, end)) {
    const key = LOCK_WORKSPACE_KEY.exec(line)?.[1];
    if (key !== undefined) blocks.push({ key, lines: [] });
    const block = blocks[blocks.length - 1];
    if (block === undefined) throw new Error(`bun.lock: unexpected line before the first workspace: ${line}`);
    block.lines.push(line);
  }
  const sorted = [...blocks].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const body = sorted.flatMap((b) => b.lines);
  return { text: [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join("\n"), warnings: r.warnings };
}
