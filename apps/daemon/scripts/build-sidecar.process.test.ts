import "../../../test-setup/require-isolation.js";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { modelServerReleaseFor, UV_VERSION, uvReleaseFor, VOICE_SAMPLES_DIR, VOICE_WORKER_SCRIPT } from "./build-sidecar-lib.js";

const TRIPLE = "aarch64-apple-darwin";
const SERVED = "not the pinned archive";
const DAEMON = resolve(import.meta.dir, "..");
const uv = uvReleaseFor(TRIPLE)!;
const modelServer = modelServerReleaseFor(TRIPLE)!;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function program(bin: string, name: string, script: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o755);
}

function copiedRepo(editLib: (source: string) => string = (s) => s) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "build-sidecar-")));
  dirs.push(root);
  const scripts = join(root, "apps/daemon/scripts");
  const target = join(root, "apps/overlay/src-tauri/target");
  const worker = join(root, "packages/voice-worker");
  const bin = join(root, "bin");
  for (const d of [scripts, target, worker, bin]) mkdirSync(d, { recursive: true });
  symlinkSync(join(DAEMON, "node_modules"), join(root, "apps/daemon/node_modules"));
  for (const f of ["build-sidecar.ts", "model-server-release.json"]) copyFileSync(join(import.meta.dir, f), join(scripts, f));
  writeFileSync(join(scripts, "build-sidecar-lib.ts"), editLib(readFileSync(join(import.meta.dir, "build-sidecar-lib.ts"), "utf8")));
  writeFileSync(join(worker, VOICE_WORKER_SCRIPT), "the worker");
  writeFileSync(join(worker, `${VOICE_WORKER_SCRIPT}.lock`), "its locked versions");
  mkdirSync(join(worker, VOICE_SAMPLES_DIR, "model"), { recursive: true });
  writeFileSync(join(worker, VOICE_SAMPLES_DIR, "model", "voice.mp3"), "a recording");
  const unpacked = join(root, "unpacked.txt");
  writeFileSync(unpacked, "");
  program(bin, "rustc", `echo "host: ${TRIPLE}"`);
  program(bin, "bun", "exit 0");
  program(bin, "codesign", "exit 0");
  program(bin, "tar", `echo "$2" >> "${unpacked}"`);
  writeFileSync(
    join(scripts, "run.ts"),
    'globalThis.fetch = (() => Promise.resolve(new Response(Bun.env.SERVED_BYTES))) as unknown as typeof fetch;\nawait import("./build-sidecar.ts");\n',
  );
  return {
    bundledWorker: join(target, "sidecar/voice-worker"),
    uvArchive: join(target, `${uv.dir}-${UV_VERSION}.tar.gz`),
    modelServerArchive: join(target, `${modelServer.dir}-${TRIPLE}.tar.gz`),
    unpacked: () => readFileSync(unpacked, "utf8").split("\n").filter(Boolean),
    build: async () => {
      const proc = Bun.spawn([process.execPath, join(scripts, "run.ts")], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, SERVED_BYTES: SERVED }, stdout: "ignore", stderr: "pipe" });
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      return { stderr, code };
    },
  };
}

test("a uv archive whose bytes do not match the pinned SHA-256 is neither kept nor unpacked, downloaded or cached", async () => {
  const repo = copiedRepo();
  writeFileSync(repo.uvArchive, "a cached copy someone changed");
  const { code, stderr } = await repo.build();
  expect(stderr).toContain(`uv ${UV_VERSION} archive SHA-256 mismatch`);
  expect(code).toBe(1);
  expect(repo.unpacked()).toEqual([]);
  expect(existsSync(repo.uvArchive)).toBe(false);
}, 30_000);

test("a model server archive whose bytes do not match the pinned SHA-256 stops the build before it is unpacked", async () => {
  const servedSha = createHash("sha256").update(SERVED).digest("hex");
  const repo = copiedRepo((source) => source.replace(uv.sha256, servedSha));
  const { code, stderr } = await repo.build();
  expect(stderr).toContain("model server");
  expect(stderr).toContain("SHA-256 mismatch");
  expect(code).toBe(1);
  expect(repo.unpacked()).toEqual([repo.uvArchive]);
  expect(existsSync(repo.modelServerArchive)).toBe(false);
}, 30_000);

test("the bundled voice worker comes with its locked library versions and the recordings of its voices", async () => {
  const repo = copiedRepo();
  await repo.build();
  expect(readFileSync(join(repo.bundledWorker, VOICE_WORKER_SCRIPT), "utf8")).toBe("the worker");
  expect(readFileSync(join(repo.bundledWorker, `${VOICE_WORKER_SCRIPT}.lock`), "utf8")).toBe("its locked versions");
  expect(readFileSync(join(repo.bundledWorker, VOICE_SAMPLES_DIR, "model", "voice.mp3"), "utf8")).toBe("a recording");
}, 30_000);
