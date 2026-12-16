/**
 * Checks for a domain door (`<domain>/index.ts`), shared by each door's own test. Pure: the test
 * imports the modules and reads the domain's files; this file only compares what it is given.
 */
import { buildGraph, type SourceText } from "./graph.js";

type Namespace = Readonly<Record<string, unknown>>;

/** The run-time export names of a module namespace, sorted (type exports are erased). */
export function exportNames(namespace: Namespace): string[] {
  return Object.keys(namespace).sort();
}

/**
 * Every door export that is not the very same value as the same-named export of the source
 * modules that have it, or that no source module has. Empty when the door only re-exports.
 */
export function doorMismatches(door: Namespace, sources: readonly Namespace[]): string[] {
  const out: string[] = [];
  for (const name of exportNames(door)) {
    const owners = sources.filter((source) => Object.keys(source).includes(name));
    if (owners.length === 0) out.push(`${name}: no source module exports it`);
    else if (owners.some((source) => source[name] !== door[name])) out.push(`${name}: not the source module's value`);
  }
  return out;
}

/** `<file> -> <door>` for every non-test file among `files` that imports the door (any import form). */
export function doorSelfImports(files: readonly SourceText[], door: string): string[] {
  const graph = buildGraph(files, []);
  const out: string[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest || file.path === door) continue;
    if (file.imports.some((imp) => imp.target === door)) out.push(`${file.path} -> ${door}`);
  }
  return out.sort();
}
