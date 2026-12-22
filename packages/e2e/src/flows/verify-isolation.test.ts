import { expect, test } from "bun:test";
import { spawnSyncBunWithoutChildIsolation } from "../../../../test-setup/keychain-guard.js";
import { readRepoText, REPO_ROOT } from "../harness.js";

test("verify.ts installs the Keychain guard and the fake Keychain by itself, with no test preload", () => {
  const script = `
    const guard = await import("./test-setup/keychain-guard.ts");
    const secrets = await import("./apps/daemon/domains/secrets/test-keychain.ts");
    const state = () => ({ guard: guard.keychainGuardInstalled(), fake: secrets.testKeychain() !== undefined });
    const before = state();
    await import("./packages/e2e/src/verify/verify.ts");
    console.log("ISOLATION " + JSON.stringify({ before, after: state() }));
  `;
  const r = spawnSyncBunWithoutChildIsolation(script, REPO_ROOT);
  const out = r.stdout.toString();
  expect(r.stderr.toString()).toBe("");
  expect(out).toContain("commands: launch | doctor");
  const line = out.split("\n").find((l) => l.startsWith("ISOLATION "));
  expect(JSON.parse(line?.slice("ISOLATION ".length) ?? "null")).toEqual({
    before: { guard: false, fake: false },
    after: { guard: true, fake: true },
  });
}, 30_000);

test("verify.ts imports its isolation before anything else, so no other module loads unguarded", () => {
  const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(readRepoText("packages/e2e/src/verify/verify.ts"));
  expect(imports.length).toBeGreaterThan(1);
  expect(imports[0]?.path).toBe("../../../../test-setup/child-isolation.js");
});
