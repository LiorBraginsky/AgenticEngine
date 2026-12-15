/**
 * The bun test preload (test-setup/test-isolation.ts) keeps every test away from the real
 * Keychain and the real home folder. Nothing here runs `security`: each refused spawn throws
 * before any process starts, and the allowed shapes are checked on the guard's decision only.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync as childSpawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  allowTestKeychainService,
  keychainGuardInstalled,
  securitySpawnRefusal,
  TEST_KEYCHAIN_SERVICE,
} from "../../../../test-setup/keychain-guard.js";
import { createKeychainConnectorSecrets } from "../connectors/secrets.js";
import { keychainItem } from "../models/chatgpt-auth/oauth-item-store.js";
import { resolveDataDir } from "../data-dir.js";
import { KEYCHAIN_SERVICE, keychainGetMacOS, resolveSecret, testKeychain } from "./cloud-secrets.js";
import { createSecretStore, keychainSetMacOS } from "./secret-store.js";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const GUARD_ERROR = /\[test-guard\] Refused to spawn security under bun test .*Fix: /;
/** An account no Keychain holds: even a broken guard would only miss on a read. */
const PROBE_ACCOUNT = `test-guard-probe-${crypto.randomUUID()}`;
const PROD_READ = ["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", PROBE_ACCOUNT];

describe("the guard refuses to spawn /usr/bin/security", () => {
  test("for service agentic-engine, through Bun.spawnSync, Bun.spawn and node:child_process", () => {
    expect(keychainGuardInstalled()).toBe(true);
    expect(() => Bun.spawnSync(PROD_READ)).toThrow(GUARD_ERROR);
    expect(() => Bun.spawnSync({ cmd: PROD_READ })).toThrow(GUARD_ERROR);
    expect(() => Bun.spawn(PROD_READ, { stdout: "ignore", stderr: "ignore" })).toThrow(GUARD_ERROR);
    expect(() => execFileSync(PROD_READ[0]!, PROD_READ.slice(1))).toThrow(GUARD_ERROR);
    // node's spawnSync reports a failed spawn in `error` instead of throwing; nothing started.
    const viaNode = childSpawnSync(PROD_READ[0]!, PROD_READ.slice(1));
    expect(viaNode.pid).toBe(0);
    expect(viaNode.error?.message).toMatch(GUARD_ERROR);
    const viaShell = childSpawnSync("/bin/sh", ["-c", `security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}`]);
    expect(viaShell.pid).toBe(0);
    expect(viaShell.error?.message).toMatch(GUARD_ERROR);
  });

  test("through Bun.$", () => {
    expect(() => Bun.$`/usr/bin/security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}`).toThrow(GUARD_ERROR);
  });

  test("the production Keychain functions cannot reach the real Keychain", async () => {
    // keychainGetMacOS turns a failed spawn into cli_not_found; the guard is why it failed.
    expect(keychainGetMacOS(KEYCHAIN_SERVICE, PROBE_ACCOUNT)).toEqual({ ok: false, reason: "cli_not_found" });
    const set = await keychainSetMacOS(KEYCHAIN_SERVICE, PROBE_ACCOUNT, "sk-ant-test-guard");
    expect(set.ok).toBe(false);
    if (!set.ok) expect(set.detail).toMatch(GUARD_ERROR);
  });

  test("without an opt-in, agentic-engine-test is refused too", () => {
    expect(securitySpawnRefusal(["/usr/bin/security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x", "-w"], "/other.test.ts")).toMatch(
      GUARD_ERROR,
    );
  });

  test("an opt-in covers agentic-engine-test argv only, never agentic-engine or stdin commands", () => {
    const file = "/opted-in.test.ts";
    const allowed = (argv: string[]) => securitySpawnRefusal(argv, file) === null;
    expect(() => allowTestKeychainService(KEYCHAIN_SERVICE as string as typeof TEST_KEYCHAIN_SERVICE)).toThrow(/only service "agentic-engine-test"/);
    // This file opts in, then checks shapes against another file name: the opt-in is per file.
    allowTestKeychainService(TEST_KEYCHAIN_SERVICE);
    expect(allowed(["/usr/bin/security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x", "-w"])).toBe(false);
    expect(securitySpawnRefusal(["/usr/bin/security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x", "-w"])).toBeNull();
    const here = (argv: string[]) => securitySpawnRefusal(argv) === null;
    expect(here(["/usr/bin/security", "add-generic-password", "-U", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x", "-w", "v"])).toBe(true);
    expect(here(["/usr/bin/security", "delete-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x"])).toBe(true);
    expect(here(PROD_READ)).toBe(false);
    expect(here(["/usr/bin/security", "-i"])).toBe(false);
    expect(here(["/usr/bin/security", "find-generic-password", "-a", "x", "-w"])).toBe(false);
    expect(here(["/usr/bin/security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-s", KEYCHAIN_SERVICE])).toBe(false);
    expect(here(["/usr/bin/security", "find-generic-password", `-s${KEYCHAIN_SERVICE}`, "-s", TEST_KEYCHAIN_SERVICE])).toBe(false);
    expect(here(["/usr/bin/security", "dump-keychain", "-s", TEST_KEYCHAIN_SERVICE])).toBe(false);
    expect(here(["security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x"])).toBe(false);
    expect(here(["/bin/sh", "-c", `security find-generic-password -s ${TEST_KEYCHAIN_SERVICE} -a x`])).toBe(false);
    // Even opted in, the production service throws at the spawn.
    expect(() => Bun.spawnSync(PROD_READ)).toThrow(GUARD_ERROR);
  });

  test("other programs still run", () => {
    const r = Bun.spawnSync([process.execPath, "-e", "process.stdout.write('ok')"], { stdout: "pipe", stderr: "ignore" });
    expect(new TextDecoder().decode(r.stdout)).toBe("ok");
  });
});

describe("the default secrets store under bun test is the in-memory fake", () => {
  test("API keys, connector secrets and Keychain items written through the defaults land in the fake", async () => {
    const fake = testKeychain();
    expect(fake).toBeDefined();
    expect(await createSecretStore().set("GOOGLE_API_KEY", "AIza-test-isolation")).toEqual({ ok: true });
    expect(fake!.get(KEYCHAIN_SERVICE, "GOOGLE_API_KEY")).toEqual({ ok: true, value: "AIza-test-isolation" });
    expect(resolveSecret("GOOGLE_API_KEY")).toEqual({ ok: true, key: "AIza-test-isolation", source: "keychain" });

    const connectors = createKeychainConnectorSecrets();
    expect(await connectors.set("connector.demo.env.TOKEN", "fake token value")).toBe(true);
    expect(connectors.get("connector.demo.env.TOKEN")).toBe("fake token value");
    await connectors.delete("connector.demo.env.TOKEN");
    expect(fake!.get(KEYCHAIN_SERVICE, "connector.demo.env.TOKEN")).toEqual({ ok: false, reason: "missing" });

    expect(await keychainItem("CHATGPT_HOST_ID").write("host-test-isolation")).toEqual({ ok: true });
    expect(fake!.get(KEYCHAIN_SERVICE, "CHATGPT_HOST_ID")).toEqual({ ok: true, value: "host-test-isolation" });
  });

  test("outside bun test nothing installs it: production keeps the macOS backend", () => {
    const module = join(import.meta.dir, "cloud-secrets.ts");
    const script = `const m = await import(${JSON.stringify(module)}); process.stdout.write(String(m.testKeychain() === undefined));`;
    const r = Bun.spawnSync([process.execPath, "-e", script], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
    expect(new TextDecoder().decode(r.stderr)).toBe("");
    expect(new TextDecoder().decode(r.stdout)).toBe("true");
  });
});

describe("HOME and AGENTIC_DATA_DIR point at a temporary folder", () => {
  test("in this process, homedir() follows HOME, and an unset data dir still lands there", () => {
    // Other test files may have set their own AGENTIC_DATA_DIR; HOME is what this checks here.
    const home = process.env.HOME ?? "";
    expect(home.startsWith(join(tmpdir(), "agentic-test-home-"))).toBe(true);
    expect(home).not.toBe(userInfo().homedir);
    expect(homedir()).toBe(home);
    const saved = process.env.AGENTIC_DATA_DIR;
    delete process.env.AGENTIC_DATA_DIR;
    try {
      expect(resolveDataDir()).toBe(join(home, ".agentic-engine"));
    } finally {
      if (saved !== undefined) process.env.AGENTIC_DATA_DIR = saved;
    }
  });

  test("a fresh one per test process, removed when that process exits", async () => {
    const fixture = join(REPO_ROOT, "test-setup/fixtures/temp-home-probe.fixture.ts");
    const proc = Bun.spawn([process.execPath, "test", fixture], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(0);
    const line = (out + err).split("\n").find((l) => l.startsWith("TEMP_HOME_PROBE "));
    expect(line).toBeDefined();
    const seen = JSON.parse(line!.slice("TEMP_HOME_PROBE ".length)) as { home: string; dataDir: string; homedir: string };
    expect(seen.home.startsWith(join(tmpdir(), "agentic-test-home-"))).toBe(true);
    expect(seen.home).not.toBe(process.env.HOME);
    expect(seen.dataDir).toBe(join(seen.home, ".agentic-engine"));
    expect(seen.homedir).toBe(seen.home);
    expect(existsSync(seen.home)).toBe(false);
  });
});
