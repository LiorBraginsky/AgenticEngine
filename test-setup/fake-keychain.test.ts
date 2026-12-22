import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("a Keychain item one test file writes is never visible in another file of the same run", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fake-keychain-")));
  dirs.push(dir);
  const files = ["one", "two"].map((own) => {
    const other = own === "one" ? "two" : "one";
    const file = join(dir, `${own}.test.ts`);
    writeFileSync(
      file,
      `import { expect, test } from "bun:test";
import { testKeychain } from ${JSON.stringify(join(REPO_ROOT, "apps/daemon/domains/secrets/test-keychain.ts"))};
test("${own}", async () => {
  const keychain = testKeychain()!;
  expect(await keychain.set("agentic-engine-test", "${own}", "fake-value")).toEqual({ ok: true });
  expect(keychain.get("agentic-engine-test", "${own}")).toEqual({ ok: true, value: "fake-value" });
  expect(keychain.get("agentic-engine-test", "${other}")).toEqual({ ok: false, reason: "missing" });
  console.log("RAN ${own} " + process.pid);
});
`,
    );
    return file;
  });
  const proc = Bun.spawn([process.execPath, "test", ...files], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect({ code, err: code === 0 ? "" : err }).toEqual({ code: 0, err: "" });
  const ran = [...out.matchAll(/^RAN (\w+) (\d+)$/gm)];
  expect(ran.map((m) => m[1]).toSorted()).toEqual(["one", "two"]);
  expect(new Set(ran.map((m) => m[2])).size).toBe(1);
}, 30_000);
