import "../../../test-setup/require-isolation.js";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("the daemon is compiled so that it never loads a .env or a bunfig from the folder it starts in", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "build-sidecar-compile-")));
  dirs.push(root);
  const scripts = join(root, "apps/daemon/scripts");
  const bin = join(root, "bin");
  const compiled = join(root, "bun-args.txt");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(bin);
  symlinkSync(resolve(import.meta.dir, "../node_modules"), join(root, "apps/daemon/node_modules"));
  for (const f of ["build-sidecar.ts", "build-sidecar-lib.ts", "model-server-release.json"]) copyFileSync(join(import.meta.dir, f), join(scripts, f));
  const programs = { rustc: `echo "host: aarch64-apple-darwin"`, bun: `printf '%s\\n' "$@" > "${compiled}"\nexit 7` };
  for (const [name, script] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }

  const proc = Bun.spawn([process.execPath, join(scripts, "build-sidecar.ts")], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` }, stdout: "ignore", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL" });
  expect(await proc.exited).toBe(7);
  const args = readFileSync(compiled, "utf8").trim().split("\n");
  expect(args.slice(0, 2)).toEqual(["build", "--compile"]);
  expect(args.filter((arg) => arg.includes("autoload")).toSorted()).toEqual(["--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv"]);
}, 30_000);
