import "../../../../test-setup/require-isolation.js";
import { expect, test } from "bun:test";
import { resolve } from "node:path";

const WORKER_DIR = resolve(import.meta.dir, "../../../../packages/voice-worker");

const HAS_NUMPY = Bun.spawnSync(["python3", "-c", "import numpy"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

test("voice worker Python tests pass", () => passes("test_protocol"), 120_000);

test.if(HAS_NUMPY)("slow and fast speech keep the pitch, have the right length and no clicks", () => passes("test_speed"), 120_000);

async function passes(module: string): Promise<void> {
  const proc = Bun.spawn(["python3", "-m", "unittest", module], {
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
}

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
