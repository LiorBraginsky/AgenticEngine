import ts from "typescript";
import type { Violation } from "./rules.js";

export const DESIGN_ROOT = "apps/overlay/src/ui/";
const OVERLAY = "apps/overlay/";
const DOORS = [`${DESIGN_ROOT}index.ts`, `${DESIGN_ROOT}ds.ts`];
const GALLERY_DOOR = { from: "apps/overlay/src/gallery.ts", to: `${DESIGN_ROOT}ds-gallery.ts` };
const THEME_ROOTS = [DESIGN_ROOT, "apps/overlay/src/appearance/", "apps/overlay/src/presence/"];
const EMBEDDED_LOOK = ["packages/contracts/src/approval-card.ts"];

const FIXES = {
  colour: "take a colour token, var(--ds-...)",
  "text size": "take a font token, var(--ds-text-...) and var(--ds-font...)",
  radius: "take a radius token, var(--ds-radius-...)",
  shadow: "take a shadow token, var(--ds-shadow), var(--ds-edge) or a new one in ui/tokens.css",
  motion: "take a duration token, var(--ds-fast) or var(--ds-med)",
  control: `style the control in ${DESIGN_ROOT}, not from a feature`,
  "part of ui": `change the component in ${DESIGN_ROOT} (or give it an option) instead of restyling its .ds-* or .dd-* parts`,
  element: `call the component from ${DESIGN_ROOT}index.ts (button, dropdown, textField, toggle, segments...); if it is missing, add it there`,
  "inline look": "move the look to a class with tokens; code sets only geometry and live data",
  door: `import the design system through ${DESIGN_ROOT}index.ts`,
  upward: `the design system knows no feature; pass what it needs as an option`,
} as const;
export type DesignKind = keyof typeof FIXES;

export interface DesignFinding {
  path: string;
  kind: DesignKind;
  line: number;
  what: string;
}

const RAW_COLOUR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*[\d.]|(?<![\w-])(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink)(?![\w-])/gi;
const LENGTH = /(?<![\w.-])(?:\d*\.)?\d+(?:px|r?em|pt)\b/;
const TIME = /(?<![\w.-])(?:\d*\.)?\d*[1-9]\d*m?s\b/;
const CONTROLS = new Set(["button", "select", "input", "textarea", "option", "datalist", "dialog"]);
const LOOK_PROPERTY = /^(?:color|background|border|font|boxShadow|box-shadow|outline|fill|stroke|cssText$)/;

const blank = (text: string): string => text.replace(/[^\n]/g, " ");
const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;
const withoutVars = (value: string): string => {
  let now = value;
  for (let last = ""; last !== now; ) {
    last = now;
    now = now.replace(/var\([^()]*\)/g, " ");
  }
  return now;
};

function controlSelector(selector: string): boolean {
  return selector.split(",").some((one) => {
    const last = one.replace(/\([^()]*\)/g, "").trim().split(/[\s>+~]+/).at(-1) ?? "";
    return CONTROLS.has(/^[a-z]+/.exec(last)?.[0] ?? "");
  });
}

export function cssFindings(path: string, source: string): DesignFinding[] {
  const text = source.replace(/\/\*[\s\S]*?\*\/|url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, blank);
  const out: DesignFinding[] = [];
  const add = (kind: DesignKind, index: number, what: string): void => void out.push({ path, kind, line: lineAt(text, index), what: what.trim().replace(/\s+/g, " ").slice(0, 90) });

  for (const m of text.matchAll(/([^{};]+)\{/g)) {
    const selector = m[1] ?? "";
    const start = m.index + (selector.length - selector.trimStart().length);
    if (selector.trim().startsWith("@")) continue;
    if (/\.(?:ds|dd)(?=-|\b)/.test(selector)) add("part of ui", start, selector);
    if (controlSelector(selector)) add("control", start, selector);
  }
  for (const m of text.matchAll(/(?<=[{;]\s*)([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    const [whole, property = "", value = ""] = m;
    const raw = withoutVars(value);
    if (!/(?:^|-)mask(?:-|$)/.test(property)) for (let i = [...value.matchAll(RAW_COLOUR)].length; i > 0; i -= 1) add("colour", m.index, whole);
    if ((property === "font" || property === "font-size") && LENGTH.test(raw)) add("text size", m.index, whole);
    if (property === "font-family" && !/^\s*(?:inherit)?\s*$/.test(raw)) add("text size", m.index, whole);
    if (/^border(?:-\w+){0,2}-radius$/.test(property) && LENGTH.test(raw)) add("radius", m.index, whole);
    if (property === "box-shadow" && LENGTH.test(raw)) add("shadow", m.index, whole);
    if (/^(?:transition|animation)(?:-duration)?$/.test(property) && TIME.test(raw)) add("motion", m.index, whole);
  }
  return out;
}

const NOT_BUILDERS = /^(?:closest|matches|querySelector(?:All)?|getElementsByTagName|includes|startsWith|endsWith|indexOf|has|get|set|add|delete|addEventListener|setAttribute|getAttribute)$/;

function scriptFindings(path: string, text: string): DesignFinding[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const theme = THEME_ROOTS.some((root) => path.startsWith(root));
  const out: DesignFinding[] = [];
  const add = (kind: DesignKind, node: ts.Node, what = node.getText(file)): void =>
    void out.push({ path, kind, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, what: what.replace(/\s+/g, " ").slice(0, 90) });
  const isStyle = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && node.name.text === "style";

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
      const [first, second] = node.arguments;
      const word = first && ts.isStringLiteralLike(first) ? first.text : null;
      if (word !== null && CONTROLS.has(word) && !NOT_BUILDERS.test(callee)) add("element", node, `${callee}("${word}")`);
      if (callee === "setAttribute" && word === "style") add("inline look", node);
      if (callee === "setProperty" && word !== null && LOOK_PROPERTY.test(word)) add("inline look", node);
      if (callee === "assign" && first && isStyle(first) && second && ts.isObjectLiteralExpression(second)) {
        for (const p of second.properties) if (p.name && LOOK_PROPERTY.test(p.name.getText(file).replace(/["']/g, ""))) add("inline look", p);
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && isStyle(node.left.expression) && LOOK_PROPERTY.test(node.left.name.text)) add("inline look", node);
    if (!theme && (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node))) {
      for (const m of node.text.matchAll(RAW_COLOUR)) if (/[#(]/.test(m[0])) add("colour", node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

export interface DesignImport {
  from: string;
  to: string;
}

function importFindings(imports: readonly DesignImport[]): DesignFinding[] {
  const inside = (path: string): boolean => path.startsWith(DESIGN_ROOT);
  return imports.flatMap(({ from, to }): DesignFinding[] => {
    if (!from.startsWith(OVERLAY) || inside(from) === inside(to)) return [];
    if (inside(from)) return to.startsWith(OVERLAY) ? [{ path: from, kind: "upward", line: 1, what: `imports ${to}` }] : [];
    if (DOORS.includes(to) || (from === GALLERY_DOOR.from && to === GALLERY_DOOR.to)) return [];
    return [{ path: from, kind: "door", line: 1, what: `imports ${to}` }];
  });
}

export function isDesignScanned(path: string): boolean {
  if (EMBEDDED_LOOK.includes(path)) return true;
  if (path.startsWith(DESIGN_ROOT) || !path.startsWith(OVERLAY)) return false;
  return /^apps\/overlay\/(?:src\/.*\.(?:css|ts)|[\w-]+\.html)$/.test(path) && !/\.(?:test|test-util|fixture|d)\.ts$/.test(path);
}

export function designFindings(path: string, text: string): DesignFinding[] {
  if (path.endsWith(".css")) return cssFindings(path, text);
  if (path.endsWith(".ts")) return scriptFindings(path, text);
  const styles = [...text.matchAll(/(<style[^>]*>)([\s\S]*?)<\/style>/g)].flatMap((m) => {
    const before = lineAt(text, m.index + (m[1] ?? "").length) - 1;
    return cssFindings(path, m[2] ?? "").map((f) => ({ ...f, line: f.line + before }));
  });
  const inline = [...text.matchAll(/\sstyle\s*=\s*["'][^"']*["']/g)].map((m): DesignFinding => ({ path, kind: "inline look", line: lineAt(text, m.index + 1), what: m[0].trim() }));
  const controls = [...text.matchAll(/<(button|select|input|textarea|datalist|dialog)\b/g)].map((m): DesignFinding => ({ path, kind: "element", line: lineAt(text, m.index), what: m[0] }));
  return [...styles, ...inline, ...controls];
}

export function designCounts(findings: readonly DesignFinding[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const f of findings) counts.set(`${f.path} ${f.kind}`, (counts.get(`${f.path} ${f.kind}`) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function collectDesign(files: Iterable<readonly [path: string, text: string]>, imports: readonly DesignImport[]): DesignFinding[] {
  return [...[...files].flatMap(([path, text]) => designFindings(path, text)), ...importFindings(imports)];
}

export function r18Design(findings: readonly DesignFinding[], baseline: Readonly<Record<string, number>>): Violation[] {
  const now = designCounts(findings);
  return [...new Set([...Object.keys(now), ...Object.keys(baseline)])].sort().flatMap((key): Violation[] => {
    const [count, allowed] = [now[key] ?? 0, baseline[key] ?? 0];
    if (count === allowed) return [];
    if (count < allowed) {
      const change = count === 0 ? "delete the entry" : `lower it to ${count}`;
      return [{ rule: "R18", key, message: `R18 design system: baseline "${key}" is ${allowed}, the code has ${count}; ${change} in baseline.json so it cannot grow back.` }];
    }
    const own = findings.filter((f) => `${f.path} ${f.kind}` === key);
    const kind = own[0]?.kind ?? "colour";
    return [{ rule: "R18", key, message: `R18 design system: ${own[0]?.path} has ${count} "${kind}" finding(s), ${allowed} allowed; ${FIXES[kind]}.\n${own.map((f) => `    line ${f.line}: ${f.what}`).join("\n")}` }];
  });
}
