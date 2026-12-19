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

export const PLATFORM_KINDS = ["fs", "os", "child_process", "sqlite", "process", "bun", "network", "worker"] as const;
export type PlatformKind = (typeof PLATFORM_KINDS)[number];

/** Modules whose import, in any form, is platform access. The node: prefix is optional. */
const PLATFORM_MODULES: ReadonlyMap<string, PlatformKind> = new Map([
  ["fs", "fs"],
  ["fs/promises", "fs"],
  ["os", "os"],
  ["child_process", "child_process"],
  ["process", "process"],
  ["bun", "bun"],
  ["bun:sqlite", "sqlite"],
  ["net", "network"],
  ["http", "network"],
  ["https", "network"],
  ["http2", "network"],
  ["dgram", "network"],
  ["tls", "network"],
  ["worker_threads", "worker"],
]);
const NODE_MODULES_WITH_PREFIX = new Set([
  "fs",
  "fs/promises",
  "os",
  "child_process",
  "process",
  "net",
  "http",
  "https",
  "http2",
  "dgram",
  "tls",
  "worker_threads",
]);

/** Global identifiers whose every reference is platform access (Bun.serve, Bun.listen, Bun.connect, Bun.udpSocket are "bun"). */
const PLATFORM_GLOBALS: ReadonlyMap<string, PlatformKind> = new Map([
  ["process", "process"],
  ["Bun", "bun"],
  ["Worker", "worker"],
]);
/** Identifiers naming the global object, through which the globals above can also be read. */
const GLOBAL_OBJECTS = new Set(["globalThis", "global"]);

/** Ways to load a module the import graph cannot see (R8). */
export const COMPUTED_FORMS = [
  "import()",
  "require()",
  "import.meta.require",
  "import.meta.resolve",
  "createRequire",
  "module.require",
  "process.getBuiltinModule",
] as const;
export type ComputedForm = (typeof COMPUTED_FORMS)[number];

export function platformKindOf(specifier: string): PlatformKind | null {
  const bare = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
  if (bare !== specifier && !NODE_MODULES_WITH_PREFIX.has(bare)) return null;
  return PLATFORM_MODULES.get(bare) ?? null;
}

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
  /** R8: computed or loader-level module loads, in any file. */
  computed: ComputedForm[];
  /** R14: vendor names written in code (identifiers, strings, JSX text; never comments), lower case, sorted. */
  vendors: VendorName[];
  /** R15: object shapes the file declares, by sorted property names. */
  shapes: Shape[];
}

/**
 * Names of model, voice and agent vendors and their model families. R14 keeps them in adapters;
 * matched case-insensitively anywhere inside a token, so `OpenAiClient` and "claude-3" both count.
 */
export const VENDOR_NAMES = [
  "anthropic",
  "claude",
  "openai",
  "chatgpt",
  "gemini",
  "google",
  "ollama",
  "mistral",
  "deepseek",
  "qwen",
  "llama",
  "kokoro",
  "whisper",
  "parakeet",
  "elevenlabs",
] as const;
export type VendorName = (typeof VENDOR_NAMES)[number];

/** A declared object shape: a `z.object({...})` schema or a hand-written interface / object type. */
export interface Shape {
  kind: "schema" | "type";
  /** Sorted property names joined by ",". */
  keys: string;
  /** The declared name, or the schema's variable name, when there is one. */
  name: string | null;
}

/** Shapes with fewer properties are too common to call one a mirror of another. */
export const MIN_SHAPE_KEYS = 3;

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

/** A document R6 governs: .md, .mdx or .markdown, in any letter case. */
export function isDocPath(path: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(path);
}

/**
 * Build output sits where a build writes it: in the repo root, in a source root, or in a package
 * folder directly under a source root. A folder of the same name deeper in the tree is source.
 */
export function isGenerated(path: string, layout: Pick<Layout, "generatedDirs" | "sourceRoots">): boolean {
  const homes = ["", ...layout.sourceRoots.map((root) => `${root}/`)];
  return layout.generatedDirs.some((dir) =>
    homes.some((home) => {
      if (!path.startsWith(home)) return false;
      const rest = path.slice(home.length);
      if (rest.startsWith(`${dir}/`)) return true;
      if (home === "") return false;
      const slash = rest.indexOf("/");
      return slash !== -1 && rest.slice(slash + 1).startsWith(`${dir}/`);
    }),
  );
}

/** A tracked source file the graph scans: under a source root (or directly in the repo root when the layout says so), a source extension, not build output. */
export function isScannedSource(path: string, layout: Layout): boolean {
  const inRoot = layout.scanRootFiles && !path.includes("/");
  if (!inRoot && !layout.sourceRoots.some((root) => path.startsWith(`${root}/`))) return false;
  if (!SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext))) return false;
  return !isGenerated(path, layout);
}

export function buildGraph(sources: readonly SourceText[], packages: readonly WorkspacePackage[], extras: GraphExtras = {}): Graph {
  const known = new Set(sources.map((s) => s.path));
  const files = new Map<string, FileNode>();
  for (const source of sources) {
    const { specifiers, platform, computed, vendors, shapes } = scan(source);
    const imports = specifiers.map((specifier): ImportEdge => ({
      specifier,
      target: resolve(source.path, specifier, known, packages),
    }));
    for (const specifier of specifiers) {
      const kind = platformKindOf(specifier);
      if (kind !== null) platform.add(kind);
    }
    files.set(source.path, {
      path: source.path,
      isTest: isTestPath(source.path),
      lines: countLines(source.text),
      imports,
      platform: PLATFORM_KINDS.filter((k) => platform.has(k)),
      computed: COMPUTED_FORMS.filter((f) => computed.has(f)),
      vendors: VENDOR_NAMES.filter((v) => vendors.has(v)),
      shapes,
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

/** The static name a member access reads: `a.name` or `a["name"]`, else null. */
function memberName(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return null;
}

/** For `const { key } = source` or `const { key: x } = source`: the source and the key read. */
function destructured(node: ts.BindingElement): { source: ts.Expression; key: string } | null {
  const declaration = node.parent.parent;
  if (!ts.isObjectBindingPattern(node.parent) || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return null;
  const key = node.propertyName ?? node.name;
  if (!ts.isIdentifier(key)) return null;
  return { source: declaration.initializer, key: key.text };
}

/** The identifier reads a binding; false where it only names a property or declares something. */
function isReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isQualifiedName(parent)) return parent.left === id;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === id;
  const slots = parent as { name?: ts.Node; propertyName?: ts.Node; label?: ts.Node };
  return slots.name !== id && slots.propertyName !== id && slots.label !== id;
}

/**
 * The expression inside any parentheses, `as`, `satisfies`, `<T>` assertions and `!`. What the
 * compiler's internal ts.skipOuterExpressions does, written with public API (it is not in the typings).
 */
function unwrap(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isNonNullExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}
const isGlobalObject = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  return ts.isIdentifier(inner) && GLOBAL_OBJECTS.has(inner.text);
};
const isImportMeta = (node: ts.Expression): boolean => {
  const inner = unwrap(node);
  return ts.isMetaProperty(inner) && inner.keywordToken === ts.SyntaxKind.ImportKeyword;
};
const isPlainString = (node: ts.Node | undefined): boolean => node !== undefined && ts.isStringLiteral(node);

interface Scan {
  specifiers: string[];
  platform: Set<PlatformKind>;
  computed: Set<ComputedForm>;
  vendors: Set<VendorName>;
  shapes: Shape[];
}

/** The text a token carries into the program: identifiers, string and template pieces, JSX text. */
function tokenText(node: ts.Node): string | null {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) return node.text;
  return null;
}

const occurrences = (text: string, word: string): number => text.split(word).length - 1;

/** Vendor names in a lower-case token; a name seen only inside a longer one ("llama" in "ollama") does not count. */
export function vendorsIn(text: string): VendorName[] {
  return VENDOR_NAMES.filter((v) => {
    const inside = VENDOR_NAMES.filter((w) => w !== v && w.includes(v)).reduce((n, w) => n + occurrences(text, w), 0);
    return occurrences(text, v) > inside;
  });
}

/** The static property name of an object literal member or a type member, else null. */
function propertyName(name: ts.PropertyName | undefined): string | null {
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text;
  return null;
}

function shapeOf(kind: Shape["kind"], names: (string | null)[], name: string | null): Shape | null {
  if (names.some((n) => n === null)) return null; // a spread or computed key: the shape is not fully known
  const keys = [...new Set(names as string[])].sort();
  return keys.length < MIN_SHAPE_KEYS ? null : { kind, keys: keys.join(","), name };
}

/** `z.object({...})` or `z.strictObject({...})` with a literal object: its shape. */
function schemaShape(node: ts.CallExpression): Shape | null {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== "z") return null;
  if (callee.name.text !== "object" && callee.name.text !== "strictObject") return null;
  const arg = node.arguments[0];
  if (arg === undefined || !ts.isObjectLiteralExpression(arg)) return null;
  const names = arg.properties.map((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p) ? propertyName(p.name) : null));
  const holder = node.parent;
  const name = ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : null;
  return shapeOf("schema", names, name);
}

/** A top-level `interface X {...}` or `type X = {...}`: its shape. */
function typeShape(node: ts.Node): Shape | null {
  let members: ts.NodeArray<ts.TypeElement> | null = null;
  let name: string | null = null;
  if (ts.isInterfaceDeclaration(node) && node.heritageClauses === undefined) {
    members = node.members;
    name = node.name.text;
  } else if (ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type)) {
    members = node.type.members;
    name = node.name.text;
  }
  if (members === null) return null;
  return shapeOf("type", members.map((m) => (ts.isPropertySignature(m) || ts.isMethodSignature(m) ? propertyName(m.name) : null)), name);
}

function scan(source: SourceText): Scan {
  const sf = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.ESNext, true, scriptKind(source.path));
  const specifiers: string[] = [];
  const platform = new Set<PlatformKind>();
  const computed = new Set<ComputedForm>();
  const vendors = new Set<VendorName>();
  const shapes: Shape[] = [];
  const addGlobal = (name: string): void => {
    const kind = PLATFORM_GLOBALS.get(name);
    if (kind !== undefined) platform.add(kind);
  };
  /** A read of `name` from an object (member access or destructuring), however it is spelled. */
  const readFrom = (owner: ts.Expression, name: string): void => {
    if (isGlobalObject(owner)) addGlobal(name);
    if (name === "createRequire") computed.add("createRequire");
    if (name === "getBuiltinModule") computed.add("process.getBuiltinModule");
    if (isImportMeta(owner) && name === "require") computed.add("import.meta.require");
    if (isImportMeta(owner) && name === "resolve") computed.add("import.meta.resolve");
    if (isImportMeta(owner) && name === "env") platform.add("process");
    if (ts.isIdentifier(owner) && owner.text === "module" && name === "require") computed.add("module.require");
  };
  const visit = (node: ts.Node): void => {
    const text = tokenText(node)?.toLowerCase();
    if (text !== undefined) for (const v of vendorsIn(text)) vendors.add(v);
    const shape = ts.isCallExpression(node) ? schemaShape(node) : typeShape(node);
    if (shape !== null) shapes.push(shape);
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
      if (isImportCall && !isPlainString(arg)) computed.add("import()");
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      specifiers.push(node.argument.literal.text);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = memberName(node);
      if (name !== null) readFrom(node.expression, name);
    } else if (ts.isBindingElement(node)) {
      const read = destructured(node);
      if (read !== null) readFrom(read.source, read.key);
    } else if (ts.isIdentifier(node)) {
      const name = node.text;
      if (name === "createRequire") computed.add("createRequire");
      if (name === "getBuiltinModule") computed.add("process.getBuiltinModule");
      if (isReference(node)) {
        addGlobal(name);
        const call = node.parent;
        const literalRequire = ts.isCallExpression(call) && call.expression === node && isPlainString(call.arguments[0]);
        if (name === "require" && !literalRequire) computed.add("require()");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { specifiers, platform, computed, vendors, shapes };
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
