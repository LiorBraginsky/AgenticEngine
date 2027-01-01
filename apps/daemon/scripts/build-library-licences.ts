import { dirname, join } from "node:path";
import { ensureDir, listFolder, pathExists, readText, realPath, runProcess, writeFileAtomic } from "@agentic/kernel";
import { z } from "zod";
import index from "./licences/index.json";
import { LICENCES_DIR, LICENCES_IN_APP } from "./build-sidecar-lib.js";

const LIBRARIES_FILE = "libraries.txt";
const NPM_PROGRAMS = ["apps/daemon", "apps/overlay"];
const RUST_PROGRAMS = ["apps/overlay/src-tauri", "packages/mac-helpers"];
const RUST_TARGET = "aarch64-apple-darwin";

export interface Library {
  name: string;
  version: string;
  licence: string;
  source: string;
  dir: string;
  texts: string[];
}

const LICENCE_FILE = /^(?:.*[-.])?(?:licen[cs]e|copying|copyright|notice)/i;
const Names = z.record(z.string(), z.string()).default({});
const NpmPackage = z.object({
  name: z.string(),
  version: z.string().default(""),
  license: z.string().default(""),
  repository: z.union([z.string(), z.object({ url: z.string() })]).optional(),
  dependencies: Names,
  optionalDependencies: Names,
  peerDependencies: Names,
});
const CargoMetadata = z.object({
  packages: z.array(z.object({ id: z.string(), name: z.string(), version: z.string(), license: z.string().nullable(), repository: z.string().nullable(), source: z.string().nullable(), manifest_path: z.string(), targets: z.array(z.object({ kind: z.array(z.string()) })) })),
  workspace_members: z.array(z.string()),
  resolve: z.object({ nodes: z.array(z.object({ id: z.string(), deps: z.array(z.object({ pkg: z.string(), dep_kinds: z.array(z.object({ kind: z.string().nullable() })) })) })) }),
});

const textsIn = (dir: string): string[] => listFolder(dir).flatMap(({ name, kind }) => (kind === "file" && LICENCE_FILE.test(name) ? [readText(join(dir, name))] : []));

const sourceOf = (url: string): string =>
  url
    .toLowerCase()
    .replace(/^git\+/, "")
    .replace(/^[a-z]+:\/\/(?:git@)?/, "")
    .replace(/(?:\.git)?(?:#.*)?\/?$/, "");

function installed(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const found = join(dir, "node_modules", name);
    if (pathExists(join(found, "package.json"))) return realPath(found);
    if (dir === dirname(dir)) return undefined;
  }
}

export function npmLibraries(packages: readonly string[]): Library[] {
  const seen = new Map<string, Library | undefined>();
  const visit = (dir: string): void => {
    if (seen.has(dir)) return;
    const p = NpmPackage.parse(JSON.parse(readText(join(dir, "package.json"))));
    const source = typeof p.repository === "string" ? p.repository : (p.repository?.url ?? "");
    seen.set(dir, dir.includes("/node_modules/") ? { name: p.name, version: p.version, licence: p.license, source: sourceOf(source), dir, texts: textsIn(dir) } : undefined);
    for (const name of Object.keys({ ...p.dependencies, ...p.optionalDependencies, ...p.peerDependencies })) {
      const found = installed(name, dir);
      if (found !== undefined) visit(found);
      else if (name in p.dependencies) throw new Error(`${p.name} needs ${name}, which is not installed: run bun install`);
    }
  };
  for (const dir of packages) visit(realPath(dir) ?? dir);
  return [...seen.values()].filter((l) => l !== undefined);
}

export function rustLibraries(metadata: string): Library[] {
  const { packages, workspace_members, resolve } = CargoMetadata.parse(JSON.parse(metadata));
  const byId = new Map(packages.map((p) => [p.id, p]));
  const needs = new Map(resolve.nodes.map((n) => [n.id, n.deps.filter((d) => d.dep_kinds.some((k) => k.kind === null)).map((d) => d.pkg)]));
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id) || byId.get(id)?.targets.every((t) => t.kind.every((k) => k === "proc-macro" || k === "custom-build"))) return;
    seen.add(id);
    needs.get(id)?.forEach(visit);
  };
  workspace_members.forEach(visit);
  return packages
    .filter((p) => seen.has(p.id) && p.source !== null)
    .map((p) => ({ name: p.name, version: p.version, licence: p.license ?? "", source: sourceOf(p.repository ?? ""), dir: dirname(p.manifest_path), texts: textsIn(dirname(p.manifest_path)) }));
}

const SHORTEST_LICENCE = 300;
const hasTerms = (l: Library): boolean => l.texts.some((text) => text.trim().length >= SHORTEST_LICENCE);

export function withKnownTexts(libraries: readonly Library[], kept: string): Library[] {
  const known = new Map(Object.entries(index.bySource));
  return libraries.map((l) => {
    const file = hasTerms(l) ? undefined : known.get(l.source);
    return file === undefined ? l : { ...l, texts: [...l.texts, readText(join(kept, file))] };
  });
}

export function heldInside(libraries: readonly Library[], kept: string): Library[] {
  const used = new Set(libraries.map((l) => l.name));
  return Object.entries(index.inside).flatMap(([holder, parts]) =>
    used.has(holder) ? parts.map(({ name, source, file }) => ({ name, version: `(inside ${holder})`, licence: "", source, dir: kept, texts: [readText(join(kept, file))] })) : [],
  );
}

export function otherPrograms(kept: string): Library[] {
  return index.programs.map(({ name, source, files }) => ({ name, version: "", licence: "", source, dir: kept, texts: files.map((file) => readText(join(kept, file))) }));
}

export const withoutText = (libraries: readonly Library[]): string[] => libraries.filter((l) => !hasTerms(l)).map((l) => `${l.name} ${l.version} (${l.source})`);

export function libraryLicences(libraries: readonly Library[]): string {
  const groups = new Map<string, Set<string>>();
  for (const l of libraries) {
    const line = [`${l.name} ${l.version}`.trim(), l.licence, l.source].filter((s) => s !== "").join(", ");
    for (const text of l.texts) {
      const key = text.replace(/\r\n/g, "\n").trim();
      groups.set(key, (groups.get(key) ?? new Set()).add(line));
    }
  }
  const parts = [...groups].map(([text, names]) => `${[...names].sort().join("\n")}\n\n${text}\n`).sort();
  return ["Engine is built with the work of others. Each part below names the libraries and the licence they come under.\n", ...parts].join(`\n${"=".repeat(80)}\n\n`);
}

async function cargoMetadata(dir: string): Promise<string> {
  const { code, stdout } = await runProcess(["cargo", "metadata", "--format-version", "1", "--locked", "--filter-platform", RUST_TARGET, "--manifest-path", join(dir, "Cargo.toml")], { stdout: "pipe" });
  if (code !== 0 || stdout === undefined) throw new Error(`cargo metadata failed in ${dir}`);
  return stdout;
}

export async function gatherLibraryLicences(repo: string, srcTauri: string, metadata = cargoMetadata): Promise<string[]> {
  const kept = join(repo, "apps/daemon/scripts/licences");
  const rust = await Promise.all(RUST_PROGRAMS.map((dir) => metadata(join(repo, dir))));
  const libraries = withKnownTexts([...npmLibraries(NPM_PROGRAMS.map((dir) => join(repo, dir))), ...rust.flatMap(rustLibraries)], kept);
  ensureDir(join(srcTauri, LICENCES_DIR));
  writeFileAtomic(join(srcTauri, LICENCES_DIR, LIBRARIES_FILE), libraryLicences([...libraries, ...heldInside(libraries, kept), ...otherPrograms(kept)]), { mode: 0o644, temp: "fixed" });
  return withoutText(libraries);
}

export function carriesLibraryLicences(app: string, srcTauri: string): boolean {
  const carried = join(app, LICENCES_IN_APP, LIBRARIES_FILE);
  return pathExists(carried) && readText(carried) === readText(join(srcTauri, LICENCES_DIR, LIBRARIES_FILE));
}
