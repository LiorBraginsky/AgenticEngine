import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { filesWithBuildPaths, withoutBuildPaths } from "./build-sidecar-lib.js";

let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "build-paths-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a Rust program built with the release settings holds no path of the person who built it", () => {
  const place = { home: join(root, "Users", "some one"), repo: join(root, "Users", "some one", "work", "engine") };
  const source = join(place.repo, "main.rs");
  mkdirSync(place.repo, { recursive: true });
  writeFileSync(source, 'fn main() { let n = std::env::args().count(); if n > 5 { panic!("too many: {n}"); } }\n');
  const toolchain = process.env["RUSTUP_HOME"] ?? join(userInfo().homedir, ".rustup");
  const build = (name: string, env: Record<string, string | undefined>): string[] => {
    const app = join(root, name);
    mkdirSync(app);
    const flags = env["CARGO_ENCODED_RUSTFLAGS"]?.split("\x1f") ?? [];
    const p = Bun.spawnSync(["rustc", "--edition=2021", "-O", "-Cstrip=symbols", ...flags, "-o", join(app, "program"), source], { env: { ...process.env, RUSTUP_HOME: toolchain }, stdout: "ignore", stderr: "pipe" });
    expect({ said: p.stderr.toString(), exit: p.exitCode }).toEqual({ said: "", exit: 0 });
    return filesWithBuildPaths(app, place);
  };
  expect(build("plain", {})).toEqual(["program"]);
  expect(build("clean", withoutBuildPaths({}, place))).toEqual([]);
}, 60_000);

test("the flags someone already set stay, before ours", () => {
  const place = { home: "/Users/someone", repo: "/work/engine" };
  const ours = ["--remap-path-prefix=/Users/someone=~", "--remap-path-prefix=/work/engine=engine"];
  const flags = (env: Record<string, string>): string[] | undefined => withoutBuildPaths(env, place)["CARGO_ENCODED_RUSTFLAGS"]?.split("\x1f");
  expect(flags({ RUSTFLAGS: "-C debuginfo=0" })).toEqual(["-C", "debuginfo=0", ...ours]);
  expect(flags({ RUSTFLAGS: "-g", CARGO_ENCODED_RUSTFLAGS: "--cfg\x1fa b" })).toEqual(["--cfg", "a b", ...ours]);
});

test("every file of ours in the app is looked at, and the programs downloaded from others are not", () => {
  const files = {
    "Contents/MacOS/Engine": "/Users/someone/.cargo/registry/x.rs",
    "Contents/MacOS/Engine Core": "/Users/someone-else/x.ts",
    "Contents/Resources/mac-helpers/Engine Screen": "\0\xff/work/engine/packages/x.rs",
    "Contents/Resources/model-server/llama-server": "/Users/someone/llama.cpp",
    "Contents/Resources/bin/uv": "/Users/someone/uv",
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), Buffer.from(text, "latin1"));
  }
  expect(filesWithBuildPaths(root, { home: "/Users/someone", repo: "/work/engine" })).toEqual(["Contents/MacOS/Engine", "Contents/Resources/mac-helpers/Engine Screen"]);
});
