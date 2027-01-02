import { Glob, Transpiler } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import index from "./licences/index.json";
import { carriesLibraryLicences, gatherLibraryLicences, heldInside, libraryLicences, npmLibraries, otherPrograms, rustLibraries, withKnownTexts, withoutText } from "./build-library-licences.js";
import { LICENCES_DIR, LICENCES_IN_APP } from "./build-sidecar-lib.js";

const REPO = resolve(import.meta.dir, "../../..");
const LONG = "long terms ".repeat(40);
const KEPT = join(REPO, "apps/daemon/scripts/licences");
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "library-licences-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string): string {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  return join(root, path);
}
const npm = (path: string, more: object): string => put(`${path}/package.json`, JSON.stringify({ version: "1.0.0", license: "MIT", ...more }));

test("npm: what the program needs is listed, also through another library, and build tools are not", () => {
  npm("app", { name: "app", dependencies: { direct: "1" }, devDependencies: { tool: "1" } });
  npm("node_modules/direct", { name: "direct", dependencies: { deep: "1" }, optionalDependencies: { absent: "1" }, repository: { url: "git+https://github.com/Some/Direct.git" } });
  put("node_modules/direct/LICENSE.md", LONG);
  put("node_modules/direct/NOTICE", "direct notice");
  npm("node_modules/direct/node_modules/deep", { name: "deep" });
  npm("node_modules/tool", { name: "tool" });
  const found = npmLibraries([join(root, "app")]);
  expect(found.map((l) => l.name)).toEqual(["direct", "deep"]);
  expect(found[0]).toMatchObject({ source: "github.com/some/direct", licence: "MIT" });
  expect(found[0]?.texts.toSorted()).toEqual(["direct notice", LONG]);
  expect(withoutText(found)).toEqual(["deep 1.0.0 ()"]);

  npm("app", { name: "app", dependencies: { gone: "1" } });
  expect(() => npmLibraries([join(root, "app")])).toThrow("needs gone");
});

test("Rust: crates compiled into the program are listed, macros and build or test tools are not", () => {
  const crate = (name: string, kind: string, source: string | null = "registry"): object => ({ id: name, name, version: "2.0.0", license: "MIT", repository: `https://github.com/rust/${name}`, source, manifest_path: put(`${name}/Cargo.toml`, ""), targets: [{ kind: [kind] }, { kind: ["custom-build"] }] });
  put("used/LICENSE-MIT", "used terms");
  put("deep/COPYING", "deep terms");
  const dep = (pkg: string, kind: string | null = null): object => ({ pkg, dep_kinds: [{ kind }] });
  const metadata = JSON.stringify({
    packages: [crate("engine", "bin", null), crate("used", "lib"), crate("deep", "rlib"), crate("macro", "proc-macro"), crate("under-macro", "lib"), crate("builder", "lib"), crate("tester", "lib")],
    workspace_members: ["engine"],
    resolve: {
      nodes: [
        { id: "engine", deps: [dep("used"), dep("macro"), dep("builder", "build"), dep("tester", "dev")] },
        { id: "used", deps: [dep("deep")] },
        { id: "macro", deps: [dep("under-macro")] },
      ],
    },
  });
  expect(rustLibraries(metadata).map((l) => [l.name, l.texts])).toEqual([
    ["used", ["used terms"]],
    ["deep", ["deep terms"]],
  ]);
});

test("a library without its own text takes the one kept for its project, and an unknown one is told", () => {
  const [source = "", file = ""] = Object.entries(index.bySource)[0] ?? [];
  const bare = { dir: "", name: "bare", version: "1", licence: "MIT", source, texts: [] };
  const own = { ...bare, name: "own", texts: [LONG] };
  const unknown = { ...bare, name: "unknown", source: "github.com/nobody/knows", texts: ["See the LICENSE file in the root of this repository.", ""] };
  const [filled, kept, still] = withKnownTexts([bare, own, unknown], KEPT);
  expect(filled?.texts).toEqual([readFileSync(join(KEPT, file), "utf8")]);
  expect(kept?.texts).toEqual([LONG]);
  expect(withoutText(still ? [still] : [])).toEqual(["unknown 1 (github.com/nobody/knows)"]);
});

test("one text is written once under all its libraries", () => {
  const lib = (name: string, texts: string[]): { name: string; version: string; licence: string; source: string; dir: string; texts: string[] } => ({ dir: "", name, version: "1", licence: "MIT", source: "", texts });
  const text = libraryLicences([lib("b", ["same\r\n"]), lib("a", ["same", "extra"])]);
  expect(text).toContain("a 1, MIT\nb 1, MIT\n\nsame\n");
  expect(text.split("same").length).toBe(2);
  expect(text).toContain("a 1, MIT\n\nextra\n");
});

const ours = npmLibraries([join(REPO, "apps/daemon"), join(REPO, "apps/overlay")]);

test("the build writes the libraries of every program of the app, and tells a crate without a text", async () => {
  const srcTauri = join(root, "src-tauri");
  const onlyCrate = (dir: string): Promise<string> => {
    const name = `crate-of-${basename(dir)}`;
    return Promise.resolve(
      JSON.stringify({
        packages: [{ id: name, name, version: "1.0.0", license: "MIT", repository: null, source: "registry", manifest_path: put(`${name}/Cargo.toml`, ""), targets: [{ kind: ["lib"] }] }],
        workspace_members: [name],
        resolve: { nodes: [{ id: name, deps: [] }] },
      }),
    );
  };
  put("crate-of-src-tauri/LICENSE", LONG);
  expect(await gatherLibraryLicences(REPO, srcTauri, onlyCrate)).toEqual(["crate-of-mac-helpers 1.0.0 ()"]);
  const list = readFileSync(join(srcTauri, LICENCES_DIR, "libraries.txt"), "utf8");
  for (const name of ["crate-of-src-tauri", "zod", "three", "@tauri-apps/api", "ajv (inside @modelcontextprotocol/client)", "Bun", "uv", "Rust standard library"]) expect(list).toContain(`\n${name}`);
});

test("every library that our code imports is in the list", () => {
  const known = new Set([...ours.map((l) => l.name), "zod4"]);
  const scan = new Transpiler({ loader: "ts" });
  const imported = ["apps/daemon", "apps/overlay", "packages/contracts", "packages/daemon-client", "packages/kernel", "packages/protocol", "packages/voice-wire"].flatMap((dir) =>
    [...new Glob("**/*.ts").scanSync(join(REPO, dir))]
      .filter((file) => !/\.test\.ts$|node_modules|^(?:scripts|test|dist)\/|\.config\.ts$|(?:^|\/)test-/.test(file))
      .flatMap((file) => scan.scanImports(readFileSync(join(REPO, dir, file), "utf8").replace(/^#!.*/, "")).map(({ path }) => /^(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? path)),
  );
  const libraries = [...new Set(imported)].filter((name) => !/^(?:\.|\/|@agentic\/|node:|bun(?::|$))/.test(name));
  expect(libraries).toContain("three");
  expect(libraries.filter((name) => !known.has(name))).toEqual([]);
});

test("a library that a package holds in its own files is in the list too", () => {
  const listed = new Set([...ours, ...heldInside(ours, KEPT)].map((l) => l.name));
  const held = ours.flatMap(({ name, dir }) =>
    [...new Glob("**/*.{js,mjs,cjs}").scanSync(dir)].flatMap((file) =>
      [...readFileSync(join(dir, file), "utf8").matchAll(/^\s*\/\/(?:#region)?\s.*node_modules\/((?:@[\w.-]+\/)?[\w][\w.-]*)\//gm)].map((m) => ({ name, part: m[1] ?? "" })),
    ),
  );
  expect(held.map((h) => h.part)).toContain("ajv");
  expect([...new Set(held.filter((h) => !listed.has(h.part)).map((h) => `${h.part} inside ${h.name}`))]).toEqual([]);
});

test("every npm library of this repo has a licence text", () => {
  expect(ours.length).toBeGreaterThan(20);
  expect(withoutText(withKnownTexts(ours, KEPT))).toEqual([]);
  expect(withoutText([...heldInside(ours, KEPT), ...otherPrograms(KEPT)])).toEqual([]);
});

test("a list that the app lost or that is old is told", () => {
  const [app, srcTauri] = [join(root, "Engine.app"), join(root, "src-tauri")];
  put(`src-tauri/${LICENCES_DIR}/libraries.txt`, "the list");
  expect(carriesLibraryLicences(app, srcTauri)).toBe(false);
  cpSync(join(srcTauri, LICENCES_DIR), join(app, LICENCES_IN_APP), { recursive: true });
  expect(carriesLibraryLicences(app, srcTauri)).toBe(true);
  put(`src-tauri/${LICENCES_DIR}/libraries.txt`, "a newer list");
  expect(carriesLibraryLicences(app, srcTauri)).toBe(false);
});
