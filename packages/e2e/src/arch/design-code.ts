import { posix } from "node:path";
import ts from "typescript";
import { coloursInText, cssFindings, hasRawAmount, namedColours, rawColours } from "./design-css.js";
import { APPEARANCE_ROOT, blank, CONTROLS, DESIGN_ROOT, isControlRole, lineAt, setsTokens, shifted, short, TOKEN, type DesignFinding, type DesignKind } from "./design-kinds.js";

const COLOUR_DATA_ROOTS = [APPEARANCE_ROOT, "apps/overlay/src/presence/"];
const OLD_WRAPPERS: Readonly<Record<string, readonly string[]>> = { "apps/overlay/src/settings/dom": ["select", "textInput", "choice"], [`${DESIGN_ROOT}ds`]: ["popup"] };
const BUILDER = /^(?:el|h|make|create(?!Event|TextNode|Comment|Attribute)\w*)$/;
const PLAIN_TAG = /^(?:a|article|aside|code|div|figure|footer|form|h[1-6]|header|img|kbd|label|li|main|nav|ol|p|pre|section|small|span|strong|svg|table|td|tr|ul)$/;
const READS_SELECTOR = /^(?:querySelector(?:All)?|closest|matches|contains|getElementById|getElementsBy\w+)$/;
const LOOK_PROPERTY = /^(?:-?webkit-)?(?:color(?!-scheme)|background|border|font|box-shadow|text-shadow|outline|fill|stroke|(?:transition|animation)(?!-delay)|filter|backdrop-filter|css-text$)/;
const COLOUR_ATTRIBUTE = /^(?:fill|stroke|color|bgcolor|stop-color|flood-color)$/i;
const FREE_COLOUR = /^(?:none|currentColor|inherit|transparent|var\(.*\)|)$/i;
const PART_CLASS = /(?:^|\s)(?:ds|dd)-[\w-]/;

const EDITABLE = /\scontenteditable(?![\w-])(?!\s*=\s*["']?(?:false|inherit)\b)/i;
const ADDRESS = /^(?:xlink:)?(?:href|hash)$/;

const isLook = (name: string): boolean => LOOK_PROPERTY.test(name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

function nameOf(node: ts.Node): string {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return nameOf(node.argumentExpression);
  return "";
}

const isAssignment = (kind: ts.SyntaxKind): boolean => kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
const isCssText = (node: ts.Node): boolean => (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && node.getText().includes(":");

function initializerOf(id: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope !== undefined; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => nameOf(p.name) === id.text)) return undefined;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    const declared = scope.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]);
    const own = declared.find((d) => nameOf(d.name) === id.text);
    if (own) return own.initializer;
  }
  return undefined;
}

function lookThrough(node: ts.Expression, steps = 5): ts.Expression {
  const inner = ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ? node.expression : ts.isIdentifier(node) ? initializerOf(node) : undefined;
  return inner !== undefined && steps > 0 ? lookThrough(inner, steps - 1) : node;
}

function isStyle(given: ts.Expression): boolean {
  const node = lookThrough(given);
  return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && nameOf(node) === "style" && nameOf(node.expression) !== "dataset";
}

const clearsLook = (value: ts.Node): boolean => value.kind === ts.SyntaxKind.NullKeyword || (ts.isStringLiteralLike(value) && /^\s*(?:none)?\s*$/i.test(value.text));

function wordsOf(node: ts.Expression, seen: ReadonlySet<ts.Node> = new Set()): string[] {
  if (seen.has(node)) return [];
  const next = new Set([...seen, node]);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...wordsOf(node.whenTrue, next), ...wordsOf(node.whenFalse, next)];
  if (ts.isBinaryExpression(node)) return [...wordsOf(node.left, next), ...wordsOf(node.right, next)];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return wordsOf(node.expression, next);
  const value = ts.isIdentifier(node) ? initializerOf(node) : undefined;
  return value ? wordsOf(value, next) : [];
}

function makesControl(name: string, value: ts.Expression | undefined): boolean {
  if (name === "role") return value !== undefined && wordsOf(value).some(isControlRole);
  if (!/^contenteditable$/i.test(name)) return false;
  return value?.kind !== ts.SyntaxKind.FalseKeyword && !(value && ts.isStringLiteralLike(value) && /^(?:false|inherit)$/i.test(value.text));
}

function isAddress(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent) || ts.isConditionalExpression(parent)) return isAddress(parent);
  const near = ts.isBinaryExpression(parent)
    ? [parent.left, parent.right]
    : ts.isCallExpression(parent)
      ? [parent.expression, ...(ts.isPropertyAccessExpression(parent.expression) ? [parent.expression.expression] : []), ...parent.arguments]
      : ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)
        ? [parent.name]
        : [];
  return near.some((one) => ADDRESS.test(ts.isJsxNamespacedName(one) ? one.getText() : nameOf(one)));
}

function localBuilders(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && nameOf(node.expression) === "createElement") {
      const tag = node.arguments[0];
      const builder = ts.findAncestor(node, (up) => ts.isFunctionLike(up) && up.parameters.some((p) => tag !== undefined && nameOf(p.name) !== "" && nameOf(p.name) === nameOf(tag)));
      const named = builder && ts.isFunctionLike(builder) ? (builder.name ?? (ts.isVariableDeclaration(builder.parent) ? builder.parent.name : undefined)) : undefined;
      if (named) names.add(nameOf(named));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

function textWithHoles(node: ts.StringLiteralLike | ts.TemplateExpression, file: ts.SourceFile): string {
  const start = node.getStart(file) + 1;
  let text = file.text.slice(start, node.getEnd() - 1);
  if (!ts.isTemplateExpression(node)) return text;
  for (const span of node.templateSpans) {
    const from = span.expression.getFullStart() - 2 - start;
    const to = span.literal.getStart(file) + 1 - start;
    text = text.slice(0, from) + text.slice(from, to).replace(/[^\n]/g, text[from - 1] === "#" ? "_" : "1") + text.slice(to);
  }
  return text;
}

export function scriptFindings(path: string, source: string): DesignFinding[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const inDesign = path.startsWith(DESIGN_ROOT);
  const holdsColours = COLOUR_DATA_ROOTS.some((root) => path.startsWith(root));
  const builders = localBuilders(file);
  const out: DesignFinding[] = [];
  const built = new Set<ts.Node | undefined>();
  const lineOf = (position: number): number => file.getLineAndCharacterOfPosition(position).line + 1;
  const add = (kind: DesignKind, node: ts.Node, what = node.getText(file)): void => void out.push({ path, kind, line: lineOf(node.getStart(file)), what: short(what) });

  const oldWrapper = (node: ts.ImportDeclaration | ts.ExportDeclaration): void => {
    const from = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";
    const old = OLD_WRAPPERS[posix.join(posix.dirname(path), from).replace(/\.[jt]s$/, "")];
    if (old === undefined || inDesign) return;
    const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
    if (named && (ts.isNamedImports(named) || ts.isNamedExports(named))) {
      for (const one of named.elements) if (old.includes((one.propertyName ?? one.name).text)) add("element", one, `imports ${one.getText(file)} from ${from}`);
    } else if (named || ts.isExportDeclaration(node)) add("element", node);
  };

  const call = (node: ts.CallExpression): void => {
    const callee = nameOf(node.expression);
    const [first, second] = node.arguments;
    const words = first ? wordsOf(first) : [];
    if (!inDesign && (BUILDER.test(callee) || builders.has(callee)) && !(words.length > 0 && words.every((word) => PLAIN_TAG.test(word)))) {
      const control = node.arguments.flatMap((a) => wordsOf(a)).find((word) => CONTROLS.has(word));
      if (control !== undefined) {
        built.add(node);
        add("element", node, `${callee}("${control}")`);
      }
    }
    if (callee === "setAttribute") {
      const free = second !== undefined && ts.isStringLiteralLike(second) && FREE_COLOUR.test(second.text);
      if (words.includes("style") || (words.some((word) => COLOUR_ATTRIBUTE.test(word)) && !free)) add("inline look", node);
    }
    if (/^(?:set|toggle)Attribute$/.test(callee)) for (const word of words) handMade(word, second, node);
    if (callee === "setProperty" && words.some(isLook) && !(second && clearsLook(second))) add("inline look", node);
    if (callee === "setProperty" && second && words.some((word) => word.startsWith("--"))) {
      const values = wordsOf(second);
      if (!holdsColours && values.some((value) => namedColours(value).length > 0)) add("colour", node);
      if (values.some(hasRawAmount)) add("hidden size", node);
    }
    if (callee === "setProperty" && !setsTokens(path) && words.some((word) => TOKEN.test(word))) add("token", node);
    if (callee === "assign" && first && isStyle(first)) node.arguments.slice(1).forEach(styleObject);
  };

  const handMade = (name: string, value: ts.Expression | undefined, node: ts.Node): void => {
    if (!inDesign && makesControl(name, value)) add("element", node);
  };

  const styleObject = (given: ts.Expression): void => {
    const node = lookThrough(given);
    if (!ts.isObjectLiteralExpression(node)) return;
    for (const p of node.properties) if (p.name && isLook(nameOf(p.name)) && !(ts.isPropertyAssignment(p) && clearsLook(p.initializer))) add("inline look", p);
  };

  const words = (node: ts.StringLiteralLike | ts.TemplateExpression): void => {
    const parent = node.parent;
    if (ts.isLiteralTypeNode(parent) || (ts.isCallExpression(parent) && READS_SELECTOR.test(nameOf(parent.expression)))) return;
    const text = textWithHoles(node, file);
    const start = node.getStart(file) + 1;
    const css = /\{[^{}]*[\w-]\s*:[^{}]+\}/.test(text);
    const nested = /<[a-z][\w-]*[\s>]/i.test(text) ? htmlFindings(path, text) : css ? cssFindings(path, text) : null;
    if (inDesign && css) add("stray css", node);
    if (nested !== null) out.push(...shifted(nested, lineOf(start) - 1).filter((f) => !(holdsColours && f.kind === "colour")));
    else {
      if (!holdsColours && !isAddress(node)) for (const index of coloursInText(text)) out.push({ path, kind: "colour", line: lineOf(start + index), what: short(node.getText(file)) });
      if (!inDesign && PART_CLASS.test(text)) add("part of ui", node);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) oldWrapper(node);
    if (ts.isCallExpression(node)) call(node);
    if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))) {
      if ((isStyle(node.left) && isCssText(node.right)) || (isStyle(node.left.expression) && isLook(nameOf(node.left)) && !clearsLook(node.right))) add("inline look", node);
      handMade(nameOf(node.left), node.right, node);
    }
    if (ts.isPropertyAssignment(node)) {
      if (!built.has(ts.findAncestor(node, ts.isCallExpression))) handMade(nameOf(node.name), node.initializer, node);
      if (nameOf(node.name) === "style" && isCssText(node.initializer)) add("inline look", node);
      if (nameOf(node.name) === "style") styleObject(node.initializer);
      if (TOKEN.test(nameOf(node.name)) && !setsTokens(path)) add("token", node);
    }
    if (!inDesign && ts.isJsxOpeningLikeElement(node) && CONTROLS.has(node.tagName.getText(file))) add("element", node);
    if (ts.isJsxAttribute(node)) {
      const value = node.initializer;
      if (node.name.getText(file) === "style") add("inline look", node);
      handMade(node.name.getText(file), value && ts.isJsxExpression(value) ? value.expression : value, node);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) words(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

export function htmlFindings(path: string, source: string): DesignFinding[] {
  const out: DesignFinding[] = [];
  const text = source.replace(/<!--[\s\S]*?-->/g, blank).replace(/(<(style|script)\b[^>]*>)([\s\S]*?)(?=<\/\2\s*>)/gi, (whole: string, open: string, tag: string, body: string, index: number) => {
    const find = tag.toLowerCase() === "style" ? cssFindings : scriptFindings;
    out.push(...shifted(find(path, body), lineAt(source, index + open.length) - 1));
    return open + blank(whole.slice(open.length));
  });
  const add = (kind: DesignKind, index: number, what: string): void => void out.push({ path, kind, line: lineAt(text, index), what: short(what) });
  for (const m of text.matchAll(/<([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*)/gi)) {
    const [whole, tag = "", attributes = ""] = m;
    const role = /\srole\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
    const isControl = CONTROLS.has(tag.toLowerCase()) || isControlRole(role?.slice(1).join("") ?? "") || EDITABLE.test(attributes);
    if (isControl) add("element", m.index, whole);
  }
  for (const m of text.matchAll(/(?<=\s)([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const name = (m[1] ?? "").toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "style") add("inline look", m.index, m[0]);
    if (name === "class" && PART_CLASS.test(value)) add("part of ui", m.index, m[0]);
    if (COLOUR_ATTRIBUTE.test(name) && rawColours(value).length + namedColours(value).length > 0) add("colour", m.index, m[0]);
  }
  return out;
}
