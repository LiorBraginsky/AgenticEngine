import "../../../../test-setup/require-isolation.js";
import { expect, test } from "bun:test";
import { resolve } from "node:path";

const WORKER_DIR = resolve(import.meta.dir, "../../../../packages/voice-worker");

test("voice worker Python tests pass", async () => {
  const proc = Bun.spawn(["python3", "-m", "unittest", "test_protocol"], {
    cwd: WORKER_DIR,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    stdout: "ignore",
    stderr: "pipe",
  });
  try {
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (code !== 0) console.error(err.slice(-4000));
    expect(code).toBe(0);
    expect(err).toMatch(/\nOK\s*$/);
  } finally {
    proc.kill();
  }
}, 120_000);

type Requirement = { name: string; extras?: string[]; specifier?: string; git?: string; url?: string };

function asUvLocksIt(line: string): Requirement {
  const [, name = "", extras, rest = ""] = /^([\w.-]+)(?:\[([\w,-]+)\])?\s*(.*)$/.exec(line) ?? [];
  return {
    name,
    ...(extras ? { extras: extras.split(",") } : {}),
    ...(rest.startsWith("@ git+") ? { git: rest.slice("@ git+".length) } : rest.startsWith("@ ") ? { url: rest.slice(2) } : rest ? { specifier: rest } : {}),
  };
}

type Lock = { "requires-python": string; manifest: { requirements: Requirement[] }; package: { name: string; version: string; source: { git?: string } }[] };

const readLock = async (): Promise<Lock> => Bun.TOML.parse(await Bun.file(resolve(WORKER_DIR, "voice_worker.py.lock")).text()) as Lock;

const byName = (a: Requirement, b: Requirement): number => a.name.localeCompare(b.name);

test("voice_worker.py.lock matches the worker's libraries (else run `uv lock --script packages/voice-worker/voice_worker.py`)", async () => {
  const script = await Bun.file(resolve(WORKER_DIR, "voice_worker.py")).text();
  const block = /^# \/\/\/ script\n([\s\S]*?)^# \/\/\/$/m.exec(script)?.[1] ?? "";
  const asked = Bun.TOML.parse(block.replace(/^# ?/gm, "")) as { "requires-python": string; dependencies: string[] };
  const lock = await readLock();
  expect(lock["requires-python"].replaceAll(" ", "")).toBe(asked["requires-python"].replaceAll(" ", ""));
  expect(lock.manifest.requirements.toSorted(byName)).toEqual(asked.dependencies.map(asUvLocksIt).toSorted(byName));
});

test("the locked torch still has torch.jit.script, which curated-transformers 0.1 calls when Kokoro loads", async () => {
  const lock = await readLock();
  const versions = (name: string): string[] => lock.package.filter((p) => p.name === name).map((p) => p.version);
  expect(versions("curated-transformers")).toEqual(["0.1.1"]);
  expect(versions("torch")).toHaveLength(1);
  expect(Bun.semver.satisfies(versions("torch")[0]!, "<2.16.0")).toBe(true);
});

test("no library is installed through git, which a Mac without Apple's developer tools does not have", async () => {
  const lock = await readLock();
  expect(lock.package.filter((p) => p.source.git !== undefined).map((p) => p.name)).toEqual([]);
});
