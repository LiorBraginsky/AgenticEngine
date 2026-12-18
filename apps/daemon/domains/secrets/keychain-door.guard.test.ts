/**
 * The kernel's Keychain doors stay behind the test-run guard: under bun test each one is refused
 * exactly like a direct spawn of the same argv, so no test reaches the real Keychain through them.
 */
import { keychainFind, keychainInteractive, keychainRemove } from "@agentic/kernel";
import { expect, test } from "bun:test";
import { keychainGuardInstalled } from "../../../../test-setup/keychain-guard.js";
import { KEYCHAIN_SERVICE } from "./cloud-secrets.js";

const GUARD = /\[test-guard\] Refused to spawn security under bun test/;
const account = ["door-probe", crypto.randomUUID()].join("-");

function errorOf(run: () => unknown): string {
  try {
    run();
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }
  return "no error";
}

test("the guard is installed (otherwise nothing below may run)", () => {
  expect(keychainGuardInstalled()).toBe(true);
});

test("keychainFind is refused like a direct Bun.spawnSync of the same argv", () => {
  if (!keychainGuardInstalled()) throw new Error("guard missing");
  const viaDoor = errorOf(() => keychainFind(KEYCHAIN_SERVICE, account));
  const direct = errorOf(() =>
    Bun.spawnSync(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], { stderr: "pipe" }),
  );
  expect(viaDoor).toMatch(GUARD);
  expect(viaDoor).toBe(direct);
});

test("keychainInteractive and keychainRemove are refused like a direct Bun.spawn", async () => {
  if (!keychainGuardInstalled()) throw new Error("guard missing");
  const interactive = keychainInteractive(new TextEncoder().encode("help\n"), 1000);
  await expect(interactive).rejects.toThrow(GUARD);
  const direct = errorOf(() => Bun.spawn(["/usr/bin/security", "-i"], { stdout: "ignore", stderr: "ignore" }));
  await expect(keychainInteractive(new Uint8Array(), 1000)).rejects.toThrow(direct);
  const removeDirect = errorOf(() =>
    Bun.spawn(["/usr/bin/security", "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], { stdout: "ignore", stderr: "ignore" }),
  );
  expect(removeDirect).toMatch(GUARD);
  await expect(keychainRemove(KEYCHAIN_SERVICE, account)).rejects.toThrow(removeDirect);
});
