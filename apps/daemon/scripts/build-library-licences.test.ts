import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import index from "../licences/index.json";
import { carriesLibraryLicences, libraryLicences, npmLibraries, otherPrograms, rustLibraries, withKnownTexts, withoutText } from "./build-library-licences.js";
import { LICENCES_DIR, LICENCES_IN_APP } from "./build-sidecar-lib.js";

const REPO = resolve(import.meta.dir, "../../..");
const KEPT = join(REPO, "apps/daemon/licences");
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
  put("node_modules/direct/LICENSE.md", "direct terms");
  put("node_modules/direct/NOTICE", "direct notice");
  npm("node_modules/direct/node_modules/deep", { name: "deep" });
  npm("node_modules/tool", { name: "tool" });
  const found = npmLibraries([join(root, "app")]);
  expect(found.map((l) => l.name)).toEqual(["direct", "deep"]);
  expect(found[0]).toMatchObject({ source: "github.com/some/direct", licence: "MIT" });
  expect(found[0]?.texts.toSorted()).toEqual(["direct notice", "direct terms"]);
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
  const bare = { name: "bare", version: "1", licence: "MIT", source, texts: [] };
  const own = { ...bare, name: "own", texts: ["own terms"] };
  const unknown = { ...bare, name: "unknown", source: "github.com/nobody/knows" };
  const [filled, kept, still] = withKnownTexts([bare, own, unknown], KEPT);
  expect(filled?.texts).toEqual([readFileSync(join(KEPT, file), "utf8")]);
  expect(kept?.texts).toEqual(["own terms"]);
  expect(withoutText(still ? [still] : [])).toEqual(["unknown 1 (github.com/nobody/knows)"]);
});

test("one text is written once under all its libraries", () => {
  const lib = (name: string, texts: string[]): { name: string; version: string; licence: string; source: string; texts: string[] } => ({ name, version: "1", licence: "MIT", source: "", texts });
  const text = libraryLicences([lib("b", ["same\r\n"]), lib("a", ["same", "extra"])]);
  expect(text).toContain("a 1, MIT\nb 1, MIT\n\nsame\n");
  expect(text.split("same").length).toBe(2);
  expect(text).toContain("a 1, MIT\n\nextra\n");
});

test("every npm library of this repo has a licence text", () => {
  const all = withKnownTexts(npmLibraries([join(REPO, "apps/daemon"), join(REPO, "apps/overlay")]), KEPT);
  expect(all.length).toBeGreaterThan(20);
  expect(withoutText(all)).toEqual([]);
  expect(withoutText(otherPrograms(KEPT))).toEqual([]);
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
