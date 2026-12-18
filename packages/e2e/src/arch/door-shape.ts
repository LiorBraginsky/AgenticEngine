/**
 * The shape of a domain door: every statement is `export { … } from "./…"` or
 * `export type { … } from "./…"`. No `export *`, no local code, no import from outside the domain.
 */
import ts from "typescript";

/** One line per statement of the door's text that is not a named re-export from inside the domain. */
export function doorShapeProblems(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  for (const statement of source.statements) {
    const line = source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1;
    const at = `${path}:${line}`;
    if (!ts.isExportDeclaration(statement)) {
      out.push(`${at}: only re-exports belong on a door; move this code into a file of the domain`);
      continue;
    }
    if (statement.exportClause === undefined || !ts.isNamedExports(statement.exportClause)) {
      out.push(`${at}: name each export; "export *" hides what the door offers`);
      continue;
    }
    const from = statement.moduleSpecifier;
    if (from === undefined || !ts.isStringLiteral(from) || !from.text.startsWith("./")) {
      out.push(`${at}: a door re-exports only from files of its own domain ("./…")`);
    }
  }
  return out;
}
