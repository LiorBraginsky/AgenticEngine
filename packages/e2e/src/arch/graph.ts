/**
 * Import graph of the repo's tracked source files, built with the TypeScript compiler API. Pure:
 * the caller reads the files (the architecture test does), this module only parses text. Relative
 * imports and workspace package imports are resolved to repo-relative file paths.
 */
import { posix } from "node:path";
import ts from "typescript";
import type { Layout } from "./layout.js";

/** Source file extensions the graph scans and import resolution tries. TypeScript first. */
export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"] as const;

/** An import written with a JS extension may name the TypeScript file it is compiled from. */
const COMPILED_FROM: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

export const PLATFORM_KINDS = [
  "node:fs",
  "node:child_process",
  "node:os",
  "bun:sqlite",
  "Bun.spawn",
  "Bun.env",
  "process.env",
] as const;
export type PlatformKind = (typeof PLATFORM_KINDS)[number];

/** Module specifiers that count as platform access; a subpath (node:fs/promises) counts too. */
const PLATFORM_MODULES: readonly PlatformKind[] = ["node:fs", "node:child_process", "node:os", "bun:sqlite"];

export interface ImportEdge {
  specifier: string;
  /** Repo-relative path of the imported tracked source file, or null (external or unresolved). */
  target: string | null;
}

export interface FileNode {
  path: string;
  isTest: boolean;
  lines: number;
  imports: ImportEdge[];
  platform: PlatformKind[];
}

export interface Doc {
  path: string;
  lines: number;
}

export interface Coverage {
  rootTsconfig: number;
  overlayTsconfig: number;
  tests: number;
}

export interface Graph {
  files: Map<string, FileNode>;
  docs: Doc[];
  coverage: Coverage;
  /** Every tracked path (R10 reads the folders from it). */
  tracked: string[];
  /** Tracked symlinks (R10). */
  symlinks: string[];
}

/** What the graph holds besides the import graph; each part defaults to empty. */
export interface GraphExtras {
  docs?: readonly Doc[];
  coverage?: Coverage;
  tracked?: readonly string[];
  symlinks?: readonly string[];
}

export interface SourceText {
  path: string;
  text: string;
}

/** A workspace package: its name and the repo-relative path of its folder and entry file. */
export interface WorkspacePackage {
  name: string;
  dir: string;
  entry: string | null;
}

export function countLines(text: string): number {
  if (text === "") return 0;
  const parts = text.split("\n").length;
  return text.endsWith("\n") ? parts - 1 : parts;
}

/** A test file: `*.test.*` with a source extension. */
export function isTestPath(path: string): boolean {
  return SOURCE_EXTENSIONS.some((ext) => path.endsWith(`.test${ext}`));
}

/** A tracked source file the graph scans: under a source root, a source extension, not build output. */
export function isScannedSource(path: string, layout: Layout): boolean {
  if (!layout.sourceRoots.some((root) => path.startsWith(`${root}/`))) return false;
  if (!SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext))) return false;
  return !layout.generatedDirs.some((dir) => `/${path}`.includes(`/${dir}/`));
}

export function buildGraph(sources: readonly SourceText[], packages: readonly WorkspacePackage[], extras: GraphExtras = {}): Graph {
  const known = new Set(sources.map((s) => s.path));
  const files = new Map<string, FileNode>();
  for (const source of sources) {
    const { specifiers, platform } = scan(source);
    const imports = specifiers.map((specifier): ImportEdge => ({
      specifier,
      target: resolve(source.path, specifier, known, packages),
    }));
    for (const specifier of specifiers) {
      for (const kind of PLATFORM_MODULES) {
        if (specifier === kind || specifier.startsWith(`${kind}/`)) platform.add(kind);
      }
    }
    files.set(source.path, {
      path: source.path,
      isTest: isTestPath(source.path),
      lines: countLines(source.text),
      imports,
      platform: PLATFORM_KINDS.filter((k) => platform.has(k)),
    });
  }
  return {
    files,
    docs: [...(extras.docs ?? [])],
    coverage: extras.coverage ?? { rootTsconfig: 0, overlayTsconfig: 0, tests: 0 },
    tracked: [...(extras.tracked ?? [])],
    symlinks: [...(extras.symlinks ?? [])],
  };
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function scan(source: SourceText): { specifiers: string[]; platform: Set<PlatformKind> } {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.ESNext, true, scriptKind(source.path));
  const specifiers: string[] = [];
  const platform = new Set<PlatformKind>();
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const arg = node.arguments[0];
      const isImportCall = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if ((isImportCall || isRequire) && arg && ts.isStringLiteralLike(arg)) specifiers.push(arg.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      specifiers.push(node.argument.literal.text);
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const owner = node.expression.text;
      const name = node.name.text;
      if (owner === "Bun" && (name === "spawn" || name === "spawnSync")) platform.add("Bun.spawn");
      else if (owner === "Bun" && name === "env") platform.add("Bun.env");
      else if (owner === "process" && name === "env") platform.add("process.env");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { specifiers, platform };
}

function isRelative(specifier: string): boolean {
  return specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");
}

function resolve(from: string, specifier: string, known: ReadonlySet<string>, packages: readonly WorkspacePackage[]): string | null {
  if (isRelative(specifier)) return resolvePath(posix.join(posix.dirname(from), specifier), known);
  for (const pkg of packages) {
    if (specifier === pkg.name) return resolvePath(pkg.entry ?? pkg.dir, known);
    if (specifier.startsWith(`${pkg.name}/`)) {
      return resolvePath(posix.join(pkg.dir, specifier.slice(pkg.name.length + 1)), known);
    }
  }
  return null;
}

/** The file itself, its TypeScript source, the path plus an extension, or the folder's index file. */
function resolvePath(base: string, known: ReadonlySet<string>): string | null {
  const ext = posix.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  const candidates = [
    base,
    ...(COMPILED_FROM[ext] ?? []).map((e) => `${stem}${e}`),
    ...SOURCE_EXTENSIONS.map((e) => `${base}${e}`),
    ...SOURCE_EXTENSIONS.map((e) => `${base}/index${e}`),
  ];
  return candidates.find((c) => known.has(c)) ?? null;
}
