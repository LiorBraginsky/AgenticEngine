/**
 * Rewrites one TypeScript/JavaScript file for the move: relative import specifiers, path segments
 * joined to the file's own folder (import.meta.dir and friends), repo-relative path strings and
 * repo-relative paths in comments. Pure: text in, text out. Positions and token count are kept.
 */
import { posix } from "node:path";
import ts from "typescript";
import { MAPPING, PACKAGE_MOVE } from "./mapping.js";
import { isRelativeSpecifier, norm, relativeFrom, rewriteRelative, rewriteRepoPaths, type PathMapper } from "./paths.js";

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface FileResult {
  text: string;
  warnings: string[];
}

export function applyEdits(text: string, edits: readonly Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

export function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".ts") || path.endsWith(".mts") || path.endsWith(".cts")) return ts.ScriptKind.TS;
  if (path.endsWith(".json") || path.endsWith(".lock")) return ts.ScriptKind.JSON;
  return ts.ScriptKind.JS;
}

export function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
}

function isStringLike(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function isImportMeta(node: ts.Node, name: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === name &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

/** Local names of node:path functions imported under another name (`join as pjoin`). */
function pathAliases(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (!/^(node:)?path(\/posix)?$/.test(st.moduleSpecifier.text)) continue;
    const named = st.importClause?.namedBindings;
    if (named === undefined || !ts.isNamedImports(named)) continue;
    for (const el of named.elements) if (el.propertyName !== undefined) out.set(el.name.text, el.propertyName.text);
  }
  return out;
}

function calleeName(call: ts.CallExpression, aliases: ReadonlyMap<string, string> = new Map()): string | null {
  const c = call.expression;
  if (ts.isIdentifier(c)) return aliases.get(c.text) ?? c.text;
  if (ts.isPropertyAccessExpression(c)) return c.name.text;
  return null;
}

/** Every comment in the file once, as [start, end]. */
export function commentRanges(sf: ts.SourceFile): [number, number][] {
  const seen = new Map<number, number>();
  const text = sf.getFullText();
  const add = (ranges: ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) seen.set(r.pos, r.end);
  };
  const visit = (node: ts.Node): void => {
    if (isJsDoc(node)) return;
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    node.getChildren(sf).forEach(visit);
  };
  visit(sf);
  return [...seen.entries()].sort((a, b) => a[0] - b[0]);
}

interface Anchor {
  old: string;
  new: string;
}

/** "src/<x>" written relative to the package, for an <x> that leaves src: may need a hand. */
const LEAVES_SRC = MAPPING.filter((e) => e.from.startsWith(`${PACKAGE_MOVE.from}/src/`) && !e.to.startsWith(`${PACKAGE_MOVE.to}/src/`)).map((e) =>
  posix.basename(e.from).replace(/\.(ts|js)$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
);
const PACKAGE_RELATIVE = new RegExp(`(?<![\\w./-])src/(${LEAVES_SRC.join("|")})\\b`);

function isJsDoc(node: ts.Node): boolean {
  return node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;
}

/**
 * `known` tells whether a repo path exists before the move (a file, or a folder holding files);
 * a bare "./" or "../" string that resolves to one from the file's own folder is re-pointed too.
 */
export function rewriteSource(mapper: PathMapper, oldPath: string, newPath: string, text: string, known: (path: string) => boolean = () => false): FileResult {
  const sf = parse(oldPath, text);
  const aliases = pathAliases(sf);
  const oldDir = posix.dirname(oldPath);
  const newDir = posix.dirname(newPath);
  const edits: Edit[] = [];
  const warnings: string[] = [];
  const handled = new Set<ts.Node>();
  const anchors = new Map<string, Anchor>();
  const segmentValue = new Map<ts.Node, string>();
  const where = (node: ts.Node): string => `${oldPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

  const replaceInner = (node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral, value: string): void => {
    handled.add(node);
    if (value === node.text) return;
    segmentValue.set(node, value);
    edits.push({ start: node.getStart(sf) + 1, end: node.getEnd() - 1, text: value });
  };

  /** The folder an expression names, before and after the move, or null. */
  const anchorOf = (expr: ts.Expression): Anchor | null => {
    if (isImportMeta(expr, "dir") || isImportMeta(expr, "dirname") || (ts.isIdentifier(expr) && expr.text === "__dirname")) {
      return { old: oldDir, new: newDir };
    }
    if (ts.isIdentifier(expr)) return anchors.get(expr.text) ?? null;
    if (ts.isCallExpression(expr) && calleeName(expr) === "dirname" && expr.arguments.length === 1) {
      const arg = expr.arguments[0]!;
      const inner = ts.isCallExpression(arg) && calleeName(arg) === "fileURLToPath" ? arg.arguments[0] : arg;
      if (inner !== undefined && (isImportMeta(inner, "url") || isImportMeta(inner, "path") || isImportMeta(inner, "filename"))) {
        return { old: oldDir, new: newDir };
      }
    }
    if (ts.isCallExpression(expr)) return joinedPath(expr);
    return null;
  };

  const joinedSeen = new Map<ts.CallExpression, Anchor | null>();
  /** join/resolve(anchor, "a", "b", ...): rewrites the literal segments once, returns the joined path. */
  const joinedPath = (call: ts.CallExpression): Anchor | null => {
    if (!joinedSeen.has(call)) joinedSeen.set(call, joinedPathOnce(call));
    return joinedSeen.get(call) ?? null;
  };
  const joinedPathOnce = (call: ts.CallExpression): Anchor | null => {
    const name = calleeName(call, aliases);
    if ((name !== "join" && name !== "resolve") || call.arguments.length < 2) return null;
    const base = anchorOf(call.arguments[0]!);
    if (base === null) return null;
    const segs: (ts.StringLiteral | ts.NoSubstitutionTemplateLiteral)[] = [];
    for (const a of call.arguments.slice(1)) {
      if (!isStringLike(a)) break;
      segs.push(a);
    }
    if (segs.length === 0) return null;
    const oldTarget = norm(posix.join(base.old, ...segs.map((s) => s.text)));
    const m = mapper.map(oldTarget);
    for (const s of segs) handled.add(s);
    if (m.kind === "split") {
      warnings.push(`${where(call)}: path ${segs.map((s) => JSON.stringify(s.text)).join(", ")} points at ${oldTarget}, a folder the move splits; left unchanged`);
      return { old: oldTarget, new: norm(posix.join(base.new, ...segs.map((s) => s.text))) };
    }
    const newTarget = m.path;
    if (norm(posix.join(base.new, ...segs.map((s) => s.text))) === newTarget) return { old: oldTarget, new: newTarget };
    // Keep every segment but the first; the first takes the new way to the rest.
    const tail = norm(posix.join(...segs.slice(1).map((s) => s.text)));
    const head = tail === "" ? newTarget : newTarget.endsWith(`/${tail}`) ? newTarget.slice(0, -tail.length - 1) : null;
    if (head === null || tail.split("/").includes("..")) {
      warnings.push(`${where(call)}: cannot re-point ${oldTarget} -> ${newTarget} keeping the later segments; left unchanged`);
      return { old: oldTarget, new: newTarget };
    }
    replaceInner(segs[0]!, relativeFrom(base.new, head, segs[0]!.text.startsWith("./")));
    return { old: oldTarget, new: newTarget };
  };

  /** Where a folder the move splits lives on for a path that names it: where its index.ts goes. */
  const home = (dir: string): string | null => {
    const index = `${dir}/index.ts`;
    return known(index) ? posix.dirname(mapper.map(index).path) : null;
  };

  /** `const X = ["..", "..", "packages", ...].join("/")`: a folder relative to this file, kept in segments. */
  const relConsts = new Map<string, Anchor>();
  const relativeConst = (decl: ts.VariableDeclaration): void => {
    const init = decl.initializer;
    if (!ts.isIdentifier(decl.name) || init === undefined || !ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression)) return;
    const arr = init.expression.expression;
    const sep = init.arguments[0];
    if (init.expression.name.text !== "join" || sep === undefined || !isStringLike(sep) || sep.text !== "/" || !ts.isArrayLiteralExpression(arr)) return;
    if (!arr.elements.every(isStringLike)) return;
    const segs = arr.elements as unknown as readonly (ts.StringLiteral | ts.NoSubstitutionTemplateLiteral)[];
    const joined = segs.map((x) => x.text).join("/");
    if (!/^\.\.?\//.test(joined)) return;
    const oldTarget = norm(posix.join(oldDir, joined));
    if (!known(oldTarget)) return;
    for (const x of segs) handled.add(x);
    const m = mapper.map(oldTarget);
    const newTarget = m.kind === "split" ? home(oldTarget) : m.path;
    if (newTarget === null) {
      warnings.push(`${where(decl)}: "${joined}" points at ${oldTarget}, a folder the move splits; left unchanged`);
      return;
    }
    if (m.kind === "split") warnings.push(`${where(decl)}: "${joined}" points at the split folder ${oldTarget}; taken as ${newTarget}, where its index.ts goes; check by hand`);
    const depth = (d: string): number => (d === "" ? 0 : d.split("/").length);
    const ups = segs.findIndex((x) => x.text !== "..");
    // "../../../../packages/x" climbs to the repo root and down again: keep that shape.
    const next = ups === depth(oldDir) ? [...new Array<string>(depth(newDir)).fill(".."), ...newTarget.split("/")] : relativeFrom(newDir, newTarget, false).split("/");
    relConsts.set(decl.name.text, { old: oldTarget, new: newTarget });
    if (next.join("/") === joined) return;
    if (next.length !== segs.length) {
      warnings.push(`${where(decl)}: cannot re-point "${joined}" -> ${newTarget} keeping its ${segs.length} segments; left unchanged`);
      relConsts.set(decl.name.text, { old: oldTarget, new: norm(posix.join(newDir, joined)) });
      return;
    }
    segs.forEach((x, i) => {
      if (x.text !== next[i]) replaceInner(x, next[i]!);
    });
  };

  /** `${X}/rest` after a relative folder const X: re-points the rest from X's new folder. */
  const continuation = (tpl: ts.TemplateExpression): void => {
    for (const span of tpl.templateSpans) {
      if (!ts.isIdentifier(span.expression)) continue;
      const base = relConsts.get(span.expression.text);
      const run = /^\/[\w.@\-/]*/.exec(span.literal.text)?.[0];
      if (base === undefined || run === undefined) continue;
      handled.add(span.literal);
      const oldTarget = norm(posix.join(base.old, run));
      const m = mapper.map(oldTarget);
      if (m.kind === "split") {
        warnings.push(`${where(span)}: \`\${${span.expression.text}}${run}\` points at a folder the move splits; left unchanged`);
        continue;
      }
      if (norm(posix.join(base.new, run)) === m.path) continue;
      const start = span.literal.getStart(sf) + 1;
      edits.push({ start, end: start + run.length, text: `/${posix.relative(base.new, m.path)}` });
    }
  };

  const specifier = (node: ts.Node | undefined): void => {
    if (node === undefined || !isStringLike(node)) return;
    handled.add(node);
    if (!isRelativeSpecifier(node.text)) return;
    const r = rewriteRelative(mapper, node.text, oldDir, newDir, true);
    if (r.warning !== undefined) warnings.push(`${where(node)}: ${r.warning}`);
    if (r.value !== null) replaceInner(node, r.value);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier(node.moduleSpecifier);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier(node.argument.literal);
    else if (ts.isExternalModuleReference(node)) specifier(node.expression);
    else if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || name === "require" || (name === "module" && ts.isPropertyAccessExpression(callee))) {
        specifier(node.arguments[0]);
      } else if (isImportMeta(callee, "resolve") || (name === "resolve" && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "require")) {
        specifier(node.arguments[0]);
      } else {
        joinedPath(node);
      }
    } else if (ts.isTemplateExpression(node)) {
      continuation(node);
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL") {
      const [first, second] = node.arguments ?? [];
      if (first !== undefined && second !== undefined && isImportMeta(second, "url")) specifier(first);
    }
    if (ts.isVariableDeclaration(node)) relativeConst(node);
    node.forEachChild(visit);
    // After its initializer was visited (join() calls are rewritten once), a const can anchor paths.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const a = anchorOf(node.initializer);
      if (a !== null) anchors.set(node.name.text, a);
    }
  };
  visit(sf);

  // Repo-relative paths in every other string and template part.
  const strings = (node: ts.Node): void => {
    if (isJsDoc(node)) return;
    if (isStringLike(node) && !handled.has(node) && /^\.\.?\/[\w.@\-/]*$/.test(node.text)) {
      const target = norm(posix.join(oldDir, node.text));
      if (known(target) || known(target.replace(/\.js$/, ".ts"))) {
        const r = rewriteRelative(mapper, node.text, oldDir, newDir, node.text.startsWith("./"));
        if (r.warning !== undefined) warnings.push(`${where(node)}: ${r.warning}`);
        if (r.value !== null) {
          warnings.push(`${where(node)}: "${node.text}" taken as relative to its own folder -> "${r.value}"; check by hand`);
          replaceInner(node, r.value);
        }
      } else if (oldPath !== newPath) {
        warnings.push(`${where(node)}: relative path string "${node.text}" resolves to nothing from its own folder; check by hand`);
      }
      handled.add(node);
    }
    const isText = isStringLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
    if (isText && !handled.has(node)) {
      const raw = node.getText(sf);
      const r = rewriteRepoPaths(mapper, raw);
      for (const w of r.warnings) warnings.push(`${where(node)}: ${w}`);
      if (r.text !== raw) edits.push({ start: node.getStart(sf), end: node.getEnd(), text: r.text });
      if (PACKAGE_RELATIVE.test(raw) && oldPath.startsWith(`${PACKAGE_MOVE.from}/`)) warnings.push(`${where(node)}: package-relative path ${raw.slice(0, 80)} may need a hand`);
    }
    node.getChildren(sf).forEach(strings);
  };
  strings(sf);

  for (const [start, end] of commentRanges(sf)) {
    const raw = text.slice(start, end);
    const r = rewriteRepoPaths(mapper, raw);
    if (r.text !== raw) edits.push({ start, end, text: r.text });
    if (PACKAGE_RELATIVE.test(raw) && oldPath.startsWith(`${PACKAGE_MOVE.from}/`)) {
      warnings.push(`${oldPath}:${sf.getLineAndCharacterOfPosition(start).line + 1}: package-relative path in a comment may need a hand`);
    }
  }
  return { text: applyEdits(text, edits), warnings };
}
