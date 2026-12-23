import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function runFrom(cwd: string | undefined, imported: string): Promise<{ code: number; output: string; reached: boolean }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "isolation-required-")));
  dirs.push(dir);
  const file = join(dir, "probe.test.ts");
  writeFileSync(file, `import { test } from "bun:test";\nimport ${JSON.stringify(join(REPO_ROOT, imported))};\nconsole.log("BODY REACHED");\ntest("probe", () => {});\n`);
  mkdirSync(join(dir, "deep"));
  const proc = Bun.spawn([process.execPath, "test", file], { cwd: cwd ?? join(dir, "deep"), stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, output: out + err, reached: out.includes("BODY REACHED") };
}

const ENTRANCES = ["index.ts", "platform/keychain.ts", "platform/host.ts", "platform/process.ts", "platform/data-dir.ts", "platform/download.ts"].map((f) => `packages/kernel/src/${f}`);

test.each([...ENTRANCES, "test-setup/require-isolation.ts"])("a test run without the root bunfig stops before its body: %s", async (imported) => {
  const run = await runFrom(undefined, imported);
  expect(run.output).toContain("[test-guard] The test isolation is not loaded");
  expect(run.reached).toBe(false);
  expect(run.code).not.toBe(0);
}, 30_000);

test("from apps/daemon the same test stops, from the repo root it runs", async () => {
  const [inside, root] = await Promise.all([runFrom(join(REPO_ROOT, "apps/daemon"), ENTRANCES[0]!), runFrom(REPO_ROOT, ENTRANCES[0]!)]);
  expect({ code: inside.code === 0, reached: inside.reached }).toEqual({ code: false, reached: false });
  expect({ code: root.code, reached: root.reached }).toEqual({ code: 0, reached: true });
}, 30_000);
