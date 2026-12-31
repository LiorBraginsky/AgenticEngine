import { MANIFEST_FILE, ManifestSchema } from "@agentic/contracts";
import type { Graph } from "./graph.js";
import type { Layout } from "./layout.js";
import { domainOf, type Violation } from "./rules.js";

function under(path: string, root: string): boolean {
  return path.startsWith(`${root}/`);
}

const byKey = (x: Violation, y: Violation): number => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);

export function r13DomainToApp(graph: Graph, layout: Layout): Violation[] {
  const out: Violation[] = [];
  const seen = new Set<string>();
  for (const file of graph.files.values()) {
    const domain = file.isTest ? null : domainOf(file.path, layout);
    if (domain === null) continue;
    for (const { target } of file.imports) {
      if (target === null || !under(target, layout.daemonPackage) || under(target, layout.daemonRoot)) continue;
      const key = `${file.path} -> ${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        rule: "R13",
        key,
        message: `R13 domain to app: ${file.path} in domain "${domain}" imports the app file ${target}; dependencies point down, so move what it needs into the domain (or a lower one) or pass it in from the composition root.`,
      });
    }
  }
  return out.sort(byKey);
}

export function r14VendorNames(graph: Graph, layout: Pick<Layout, "adapters" | "vendorListFolders">): Violation[] {
  const adapters = layout.adapters ?? [];
  const skipped = [...adapters, ...(layout.vendorListFolders ?? [])];
  const out: Violation[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest) continue;
    if (skipped.some((dir) => under(file.path, dir))) continue;
    for (const vendor of file.vendors) {
      out.push({
        rule: "R14",
        key: `${file.path} ${vendor}`,
        message: `R14 vendor names: ${file.path} names "${vendor}" in its code; keep vendor names in an adapter folder (${adapters.join(", ") || "none listed in layout.ts"}) and reach the vendor through a neutral port.`,
      });
    }
  }
  return out.sort(byKey);
}

export function r15SchemaMirror(graph: Graph, layout: Pick<Layout, "contracts">): Violation[] {
  const inContracts = (path: string): boolean => layout.contracts.some((c) => under(path, c));
  const owners = new Map<string, string>();
  for (const file of [...graph.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (file.isTest || !inContracts(file.path)) continue;
    for (const shape of file.shapes) {
      if (shape.kind !== "schema" || owners.has(shape.keys)) continue;
      owners.set(shape.keys, `${file.path}${shape.name === null ? "" : ` (${shape.name})`}`);
    }
  }
  const out: Violation[] = [];
  const seen = new Set<string>();
  for (const file of graph.files.values()) {
    if (file.isTest || inContracts(file.path)) continue;
    for (const shape of file.shapes) {
      const owner = owners.get(shape.keys);
      const key = `${file.path} {${shape.keys}}`;
      if (owner === undefined || seen.has(key)) continue;
      seen.add(key);
      const what = shape.name === null ? "a shape" : `${shape.name}`;
      out.push({
        rule: "R15",
        key,
        message: `R15 schema mirror: ${file.path} declares ${what} with the same properties {${shape.keys}} as the schema in ${owner}; import that schema (or its z.infer type) from the contracts package instead of writing a second copy.`,
      });
    }
  }
  return out.sort(byKey);
}

export function r19HeldOpeners(graph: Graph, layout: Pick<Layout, "daemonRoot" | "appRoot" | "kernel">): Violation[] {
  const roots = [layout.daemonRoot, layout.appRoot, layout.kernel].filter((root) => root !== undefined);
  const out: Violation[] = [];
  for (const file of graph.files.values()) {
    if (file.isTest || !roots.some((root) => under(file.path, root))) continue;
    for (const opener of file.heldOpeners) {
      out.push({
        rule: "R19",
        key: `${file.path} ${opener}`,
        message: `R19 held opens: ${file.path} uses ${opener}, which holds the whole daemon while macOS asks the person about the folder; from @agentic/kernel use readUserFile, listUserFolder or replaceUserFile for a person's folder, readTextAsync or readTextStart for another file, and realPath or pathEntry to look at a path without opening it.`,
      });
    }
  }
  return out.sort(byKey);
}

export function domainUses(graph: Graph, layout: Layout, domain: string): string[] {
  const uses = new Set<string>();
  for (const file of graph.files.values()) {
    if (file.isTest || domainOf(file.path, layout) !== domain) continue;
    for (const { target } of file.imports) {
      const other = target === null ? null : domainOf(target, layout);
      if (other !== null && other !== domain) uses.add(other);
    }
  }
  return [...uses].sort();
}

export function r16Manifest(graph: Graph, layout: Layout, texts: ReadonlyMap<string, string | null>): Violation[] {
  const out: Violation[] = [];
  const add = (domain: string, what: string, fix: string): void => {
    const path = `${layout.daemonRoot}/${domain}/${MANIFEST_FILE}`;
    out.push({ rule: "R16", key: `${path} ${what}`, message: `R16 manifest: ${path} ${fix}` });
  };
  for (const domain of [...layout.domains].sort()) {
    const text = texts.get(domain) ?? null;
    if (text === null) {
      add(domain, "missing", `is missing; add one: {"id": "${domain}", "kind": "feature", "summary": "<one sentence>", "uses": ${JSON.stringify(domainUses(graph, layout, domain))}}.`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      add(domain, "json", "is not valid JSON; fix its syntax.");
      continue;
    }
    const parsed = ManifestSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
      add(domain, "schema", `does not match ManifestSchema in @agentic/contracts (${issues}); fix those fields.`);
      continue;
    }
    if (parsed.data.id !== domain) add(domain, "id", `has id "${parsed.data.id}"; set it to the folder name "${domain}".`);
    const actual = domainUses(graph, layout, domain);
    const listed = [...parsed.data.uses].sort();
    if (listed.join(",") !== actual.join(",")) {
      add(domain, "uses", `lists uses ${JSON.stringify(parsed.data.uses)}, but the code imports ${JSON.stringify(actual)}; set "uses" to ${JSON.stringify(actual)}.`);
    }
  }
  return out.sort(byKey);
}
