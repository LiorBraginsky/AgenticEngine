import { buildGraph, type SourceText } from "./graph.js";

type Namespace = Readonly<Record<string, unknown>>;

export function exportNames(namespace: Namespace): string[] {
  return Object.keys(namespace).sort();
}

export function doorMismatches(door: Namespace, sources: readonly Namespace[]): string[] {
  const out: string[] = [];
  for (const name of exportNames(door)) {
    const owners = sources.filter((source) => Object.keys(source).includes(name));
    if (owners.length === 0) out.push(`${name}: no source module exports it`);
    else if (owners.some((source) => source[name] !== door[name])) out.push(`${name}: not the source module's value`);
  }
  return out;
}

export function doorSelfImports(files: readonly SourceText[], door: string): string[] {
  const graph = buildGraph(files, []);
  const out: string[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest || file.path === door) continue;
    if (file.imports.some((imp) => imp.target === door)) out.push(`${file.path} -> ${door}`);
  }
  return out.sort();
}
