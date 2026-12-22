import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { keychainSetMacOS, SECURITY_LINE_MAX } from "../apps/daemon/domains/secrets/index.js";
import { createFakeKeychain } from "./fake-keychain.js";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("a Keychain item one test file writes is never visible in another file of the same run, even one of the same name or in the same folder", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fake-keychain-")));
  dirs.push(dir);
  const paths = ["one/same", "two/same", "one/other"];
  for (const folder of ["one", "two"]) mkdirSync(join(dir, folder));
  const files = paths.map((own) => {
    const file = join(dir, `${own}.test.ts`);
    writeFileSync(
      file,
      `import { expect, test } from "bun:test";
import { testKeychain } from ${JSON.stringify(join(REPO_ROOT, "apps/daemon/domains/secrets/test-keychain.ts"))};
test("${own}", async () => {
  const keychain = testKeychain()!;
  expect(await keychain.set("agentic-engine-test", "${own}", "fake-value")).toEqual({ ok: true });
  expect(keychain.get("agentic-engine-test", "${own}")).toEqual({ ok: true, value: "fake-value" });
  const seen = ${JSON.stringify(paths)}.filter((path) => keychain.get("agentic-engine-test", path).ok);
  expect(seen).toEqual(["${own}"]);
  console.log("RAN ${own} " + process.pid);
});
`,
    );
    return file;
  });
  const proc = Bun.spawn([process.execPath, "test", ...files], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect({ code, err: code === 0 ? "" : err }).toEqual({ code: 0, err: "" });
  const ran = [...out.matchAll(/^RAN (\S+) (\d+)$/gm)];
  expect(ran.map((m) => m[1]).toSorted()).toEqual(paths.toSorted());
  expect(new Set(ran.map((m) => m[2])).size).toBe(1);
}, 30_000);

test("the fake refuses the values the real Keychain writer refuses, and keeps nothing of them", async () => {
  const keychain = createFakeKeychain();
  for (const value of ["", "two words", "line\nbreak", 'quo"te', "a".repeat(SECURITY_LINE_MAX)]) {
    const refused = await keychainSetMacOS("agentic-engine-test", "refused", value);
    expect(refused).toEqual({ ok: false, detail: expect.stringMatching(/^value /) });
    expect(await keychain.set("agentic-engine-test", "refused", value)).toEqual(refused);
  }
  expect(keychain.items().size).toBe(0);
});
