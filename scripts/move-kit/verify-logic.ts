/**
 * Pure checks behind verify-pure.ts: is a text change only a change of paths? Code tokens must be
 * identical; strings and comments may differ only in path words that keep their last segment.
 * Config files may also grow or shrink their string lists.
 */
import ts from "typescript";
import { commentRanges, parse } from "./source-rewrite.js";

const SPLIT = /([^\w.@*\-/]+)/;

function lastSegment(word: string): string {
  const trimmed = word.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** Null when `after` differs from `before` only in path words, else the reason. */
export function pathOnlyChange(before: string, after: string): string | null {
  if (before === after) return null;
  const a = before.split(SPLIT);
  const b = after.split(SPLIT);
  if (a.length !== b.length) return `word structure changed: ${JSON.stringify(before.slice(0, 120))} -> ${JSON.stringify(after.slice(0, 120))}`;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (i % 2 === 1) return `separator changed: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`;
    if (!x.includes("/") && !y.includes("/")) return `non-path word changed: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`;
    if (lastSegment(x) !== lastSegment(y)) return `path changes its last segment: ${x} -> ${y}`;
  }
  return null;
}

function isJsDoc(node: ts.Node): boolean {
  return node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;
}

function leaves(sf: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node): void => {
    if (isJsDoc(n)) return;
    const kids = n.getChildren(sf);
    if (kids.length > 0) kids.forEach(visit);
    else if (n.kind !== ts.SyntaxKind.SyntaxList) out.push(n);
  };
  visit(sf);
  return out;
}

function isTextToken(n: ts.Node): boolean {
  return (
    n.kind === ts.SyntaxKind.StringLiteral ||
    n.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
    n.kind === ts.SyntaxKind.TemplateHead ||
    n.kind === ts.SyntaxKind.TemplateMiddle ||
    n.kind === ts.SyntaxKind.TemplateTail
  );
}

function at(sf: ts.SourceFile, n: ts.Node): string {
  return `line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
}

function comments(sf: ts.SourceFile): string[] {
  const text = sf.getFullText();
  return commentRanges(sf).map(([s, e]) => text.slice(s, e));
}

/** `["..", "packages", "x"].join("/")`: its string items, and the path they join to. */
function segmentJoins(sf: ts.SourceFile): { items: Set<number>; paths: string[] } {
  const items = new Set<number>();
  const paths: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "join") {
      const arr = n.expression.expression;
      const sep = n.arguments[0];
      if (ts.isArrayLiteralExpression(arr) && sep !== undefined && ts.isStringLiteral(sep) && sep.text === "/" && arr.elements.length > 0 && arr.elements.every(ts.isStringLiteral)) {
        for (const e of arr.elements) items.add(e.getStart(sf));
        paths.push(arr.elements.map((e) => (e as ts.StringLiteral).text).join("/"));
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return { items, paths };
}

/** A code file: same tokens; strings and comments differ only in path words. Problems, or []. */
export function compareSource(path: string, before: string, after: string): string[] {
  const sa = parse(path, before);
  const sb = parse(path, after);
  const la = leaves(sa);
  const lb = leaves(sb);
  if (la.length !== lb.length) return [`${path}: token count ${la.length} -> ${lb.length}`];
  const out: string[] = [];
  // A path kept in segments is checked as the path it joins to, not segment by segment.
  const ja = segmentJoins(sa);
  const jb = segmentJoins(sb);
  if (ja.paths.length !== jb.paths.length) out.push(`${path}: segment joins ${ja.paths.length} -> ${jb.paths.length}`);
  ja.paths.forEach((p, i) => {
    const why = pathOnlyChange(p, jb.paths[i] ?? "");
    if (why !== null) out.push(`${path}: joined segments: ${why}`);
  });
  la.forEach((x, i) => {
    const y = lb[i]!;
    const tx = x.getText(sa);
    const ty = y.getText(sb);
    if (x.kind !== y.kind) out.push(`${path} ${at(sa, x)}: token kind changed (${tx} -> ${ty})`);
    else if (tx !== ty) {
      if (ja.items.has(x.getStart(sa)) && jb.items.has(y.getStart(sb))) return;
      if (!isTextToken(x)) out.push(`${path} ${at(sa, x)}: code changed (${tx} -> ${ty})`);
      else {
        const why = pathOnlyChange(tx, ty);
        if (why !== null) out.push(`${path} ${at(sa, x)}: ${why}`);
      }
    }
  });
  const ca = comments(sa);
  const cb = comments(sb);
  if (ca.length !== cb.length) out.push(`${path}: comment count ${ca.length} -> ${cb.length}`);
  else {
    ca.forEach((c, i) => {
      const why = pathOnlyChange(c, cb[i]!);
      if (why !== null) out.push(`${path}: comment ${i + 1}: ${why}`);
    });
  }
  return out;
}

/** A text file without a TS/JSON grammar (YAML, shell): same lines; each differs only in path words. */
export function compareLines(path: string, before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length !== b.length) return [`${path}: line count ${a.length} -> ${b.length}`];
  const out: string[] = [];
  a.forEach((line, i) => {
    const why = pathOnlyChange(line, b[i]!);
    if (why !== null) out.push(`${path} line ${i + 1}: ${why}`);
  });
  return out;
}

function parseConfig(path: string, text: string): ts.SourceFile {
  return path.endsWith(".json") || path.endsWith(".lock") ? ts.parseJsonText(path, text) : parse(path, text);
}

/** Strings outside array literals (keys, single values), in order. */
function loneStrings(sf: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node, parent: ts.Node | null): void => {
    if (isJsDoc(n)) return;
    const kids = n.getChildren(sf);
    if (kids.length === 0 && n.kind === ts.SyntaxKind.SyntaxList) return;
    if (kids.length === 0) {
      // A list's items sit in a SyntaxList whose parent is the array literal.
      const list = parent !== null && parent.kind === ts.SyntaxKind.SyntaxList ? listOwner.get(parent) : parent;
      if (isTextToken(n) && !(list !== undefined && list !== null && ts.isArrayLiteralExpression(list))) out.push(n);
      return;
    }
    for (const k of kids) {
      if (k.kind === ts.SyntaxKind.SyntaxList) listOwner.set(k, n);
      visit(k, n);
    }
  };
  const listOwner = new Map<ts.Node, ts.Node>();
  visit(sf, null);
  return out;
}

/** The token stream of a config file with every string list folded to one "S". */
function foldedTokens(sf: ts.SourceFile): string[] {
  const tokens = leaves(sf).map((n) => (isTextToken(n) ? "S" : `${n.kind}:${n.getText(sf)}`));
  const comma = `${ts.SyntaxKind.CommaToken}:,`;
  const open = `${ts.SyntaxKind.OpenBracketToken}:[`;
  const close = `${ts.SyntaxKind.CloseBracketToken}:]`;
  const out: string[] = [];
  for (const t of tokens) {
    if (t === close && out[out.length - 1] === comma && out[out.length - 2] === "S") out.pop();
    if (t === close && out[out.length - 1] === open) out.push("S");
    if (t === "S" && out[out.length - 1] === comma && out[out.length - 2] === "S" && out[out.length - 3] === open) {
      out.pop();
      continue;
    }
    out.push(t);
  }
  return out;
}

/** A config file: code tokens identical; string lists may change their strings and length. */
export function compareConfig(path: string, before: string, after: string): string[] {
  if (/\.ya?ml$/.test(path)) return compareLines(path, before, after);
  const sa = parseConfig(path, before);
  const sb = parseConfig(path, after);
  const a = foldedTokens(sa);
  const b = foldedTokens(sb);
  if (a.length !== b.length) return [`${path}: structure changed beyond string lists (${a.length} -> ${b.length} tokens)`];
  const i = a.findIndex((t, k) => t !== b[k]);
  if (i !== -1) return [`${path}: token ${i} changed: ${a[i]} -> ${b[i]}`];
  // Strings that are not list items (keys, messages, scripts) may change path words only.
  const la = loneStrings(sa);
  const lb = loneStrings(sb);
  if (la.length !== lb.length) return [`${path}: string count outside lists ${la.length} -> ${lb.length}`];
  const out: string[] = [];
  const pathShaped = (t: string): boolean => /^["'`][\w.@*\-/]+["'`]$/.test(t) && t.includes("/");
  la.forEach((x, k) => {
    const tx = x.getText(sa);
    const ty = lb[k]!.getText(sb);
    if (pathShaped(tx) && pathShaped(ty)) return;
    const why = pathOnlyChange(tx, ty);
    if (why !== null) out.push(`${path} ${at(sa, x)}: ${why}`);
  });
  return out;
}
