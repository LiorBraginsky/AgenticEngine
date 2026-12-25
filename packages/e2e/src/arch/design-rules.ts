import { posix } from "node:path";
import ts from "typescript";
import { htmlFindings, scriptFindings } from "./design-code.js";
import { cssFindings, themeFindings } from "./design-css.js";
import { DESIGN_DOOR, DESIGN_ROOT, FIXES, lineAt, THEME_ROOT, type DesignFinding } from "./design-kinds.js";
import type { Violation } from "./rules.js";

const OVERLAY = "apps/overlay/";
const DOORS = [DESIGN_DOOR, `${DESIGN_ROOT}ds.ts`];
const GALLERY_DOOR = { from: "apps/overlay/src/gallery.ts", to: `${DESIGN_ROOT}ds-gallery.ts` };
const SHARED_SHEETS = ["tokens.css", "ds.css", "windows.css", "presence.css"].map((name) => DESIGN_ROOT + name);
const EMBEDDED_LOOK = ["packages/contracts/src/approval-card.ts"];

export interface DesignImport {
  from: string;
  to: string;
}

const componentOf = (path: string): string | null => (path.startsWith(DESIGN_ROOT) ? (/^([^/]+)\//.exec(path.slice(DESIGN_ROOT.length))?.[1] ?? null) : null);

function importLine(text: string, { from, to }: DesignImport): number {
  const bare = (path: string): string => path.replace(/\.[cm]?[jt]sx?$/, "");
  const found = ts.preProcessFile(text).importedFiles.find((i) => bare(posix.join(posix.dirname(from), i.fileName)) === bare(to));
  return found ? lineAt(text, found.pos) : 1;
}

function importKind({ from, to }: DesignImport): "door" | "upward" | null {
  if (!from.startsWith(OVERLAY)) return null;
  const [fromDesign, toDesign] = [from, to].map((path) => path.startsWith(DESIGN_ROOT));
  if (!toDesign) return fromDesign && to.startsWith(OVERLAY) ? "upward" : null;
  if (!fromDesign) return DOORS.includes(to) || (from === GALLERY_DOOR.from && to === GALLERY_DOOR.to) ? null : "door";
  const component = componentOf(to);
  const open = component === null || component === componentOf(from) || [component, "index"].some((name) => to === `${DESIGN_ROOT}${component}/${name}.ts`);
  return open ? null : "door";
}

export function isDesignScanned(path: string): boolean {
  if (EMBEDDED_LOOK.includes(path)) return true;
  if (!path.startsWith(OVERLAY) || SHARED_SHEETS.includes(path)) return false;
  const own = path.slice(OVERLAY.length);
  if (/^(?:src-tauri|dist|node_modules)\/|^vite\.config\.|\.(?:test|test-util|fixture|d)\.\w+$/.test(own)) return false;
  return /\.(?:s?css|html|[cm]?[jt]sx?)$/.test(own);
}

export function designFindings(path: string, text: string): DesignFinding[] {
  const theme = path.startsWith(THEME_ROOT);
  if (/\.html$/.test(path)) return htmlFindings(path, text);
  if (!/\.s?css$/.test(path)) return scriptFindings(path, text).filter((f) => !theme || f.kind !== "colour");
  if (theme) return themeFindings(path, text);
  const component = componentOf(path);
  const stray = path.startsWith(DESIGN_ROOT) && path !== `${DESIGN_ROOT}${component}/${component}.css`;
  return [...(stray ? [{ path, kind: "stray css" as const, line: 1, what: posix.basename(path) }] : []), ...cssFindings(path, text)];
}

export function designCounts(findings: readonly DesignFinding[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const f of findings) counts.set(`${f.path} ${f.kind}`, (counts.get(`${f.path} ${f.kind}`) ?? 0) + 1);
  return Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function collectDesign(files: Iterable<readonly [path: string, text: string]>, imports: readonly DesignImport[]): DesignFinding[] {
  const texts = new Map(files);
  const edges = imports.flatMap((edge): DesignFinding[] => {
    const kind = importKind(edge);
    return kind === null ? [] : [{ path: edge.from, kind, line: importLine(texts.get(edge.from) ?? "", edge), what: `imports ${edge.to}` }];
  });
  return [...[...texts].flatMap(([path, text]) => designFindings(path, text)), ...edges];
}

export function designParts(doorText: string): string[] {
  const file = ts.createSourceFile(DESIGN_DOOR, doorText, ts.ScriptTarget.Latest, true);
  return file.statements.flatMap((s) =>
    ts.isExportDeclaration(s) && !s.isTypeOnly && s.exportClause && ts.isNamedExports(s.exportClause) ? s.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text) : [],
  );
}

export function r18Design(findings: readonly DesignFinding[], baseline: Readonly<Record<string, number>>, parts: readonly string[] = []): Violation[] {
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
    const places = own.map((f) => `    ${f.path}:${f.line} ${f.what}`).join("\n");
    const door = `    The design system is ${DESIGN_DOOR}${parts.length > 0 ? ` and has: ${parts.join(", ")}` : ""}. If a part is missing, add it there. Do not raise baseline.json. New ones are in your git diff.`;
    return [{ rule: "R18", key, message: `R18 design system: ${own[0]?.path} has ${count} "${kind}" finding(s), ${allowed} allowed; ${FIXES[kind]}.\n${places}\n${door}` }];
  });
}
