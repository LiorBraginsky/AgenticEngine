import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");

test("a test run takes away every temporary folder its tests and their child processes forgot", async () => {
  const dir = mkdtempSync(join(tmpdir(), "temp-folder-"));
  const temp = join(dir, "temp");
  mkdirSync(temp);
  const forgets = `require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "forgotten-"))`;
  const files = ["first", "second"].map((name) => {
    const file = join(dir, `${name}.test.ts`);
    writeFileSync(file, `import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
test("forgets", () => {
  const mine = ${forgets};
  const child = Bun.spawnSync([process.execPath, "-e", ${JSON.stringify(`console.log(${forgets})`)}]).stdout.toString().trim();
  expect([mine, child].map((path) => existsSync(path))).toEqual([true, true]);
  console.log("FORGOT " + mine + " " + child);
});
`);
    return file;
  });
  const run = Bun.spawn([process.execPath, "test", ...files], { cwd: REPO_ROOT, env: { ...process.env, TMPDIR: temp }, stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  expect({ code, err: code === 0 ? "" : err }).toEqual({ code: 0, err: "" });
  const forgotten = [...out.matchAll(/^FORGOT (\S+) (\S+)$/gm)].flatMap(([, mine, child]) => [mine!, child!]);
  expect(forgotten.map((path) => path.startsWith(temp))).toEqual([true, true, true, true]);
  expect(readdirSync(temp)).toEqual([]);
}, 30_000);
