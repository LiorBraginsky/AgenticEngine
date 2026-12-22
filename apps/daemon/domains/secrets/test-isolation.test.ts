/**
 * The bun test preload (test-setup/test-isolation.ts) keeps every test away from the real
 * Keychain and the real home folder. Nothing here runs `security`: each refused spawn throws
 * before any process starts, and the allowed shapes are checked on the guard's decision only.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync, execSync, spawnSync as childSpawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  allowTestKeychainService,
  childEnvFor,
  keychainGuardInstalled,
  securitySpawnRefusal,
  spawnSyncBunWithoutChildIsolation,
  TEST_KEYCHAIN_SERVICE,
} from "../../../../test-setup/keychain-guard.js";
import { createKeychainConnectorSecrets } from "../connectors/secrets.js";
import { keychainItem } from "../models/chatgpt-auth/oauth-item-store.js";
import { resolveDataDir } from "@agentic/kernel";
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

  test("through a quoted path in a shell string, Bun.$ raw values and new Bun.$.Shell()", () => {
    expect(() => execSync(`"/usr/bin/security" find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}`)).toThrow(GUARD_ERROR);
    expect(() => execSync(`'security' find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}`)).toThrow(GUARD_ERROR);
    expect(() => Bun.$`${{ raw: `/usr/bin/security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}` }}`).toThrow(GUARD_ERROR);
    const shell = new Bun.$.Shell();
    expect(() => shell`/usr/bin/security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${PROBE_ACCOUNT}`).toThrow(GUARD_ERROR);
  });

  test("as the program after a wrapper or inside a shell -c string", () => {
    const refused = (argv: string[]) => securitySpawnRefusal(argv) !== null;
    const read = ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", PROBE_ACCOUNT];
    expect(refused(["env", "-u", "X", "FOO=1", "/usr/bin/security", ...read])).toBe(true);
    expect(refused(["nice", "-n", "5", "nohup", "security", ...read])).toBe(true);
    expect(refused(["timeout", "-s", "KILL", "5", "security", ...read])).toBe(true);
    expect(refused(["env", "-S", `security ${read.join(" ")}`])).toBe(true);
    expect(refused(["bash", "-lc", `cd /tmp && FOO=1 security ${read.join(" ")}`])).toBe(true);
    expect(refused(["sh", "-c", `if true; then sec\\urity ${read.join(" ")}; fi`])).toBe(true);
    expect(refused(["sh", "-c", `echo $(security ${read.join(" ")})`])).toBe(true);
    expect(refused(["sh", "-c", `eval "security ${read.join(" ")}"`])).toBe(true);
  });

  test("the production Keychain functions cannot reach the real Keychain", async () => {
    // keychainGetMacOS turns any failed spawn into cli_not_found (ENOENT on Linux too); the
    // message it logs shows the guard refused the spawn, not a missing binary.
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(keychainGetMacOS(KEYCHAIN_SERVICE, PROBE_ACCOUNT)).toEqual({ ok: false, reason: "cli_not_found" });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(String(logged.mock.calls[0]?.[1])).toMatch(GUARD_ERROR);
    } finally {
      logged.mockRestore();
    }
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

  test("an opted-in security command runs with the real HOME, where macOS finds the login Keychain; nothing else does", () => {
    const read = ["/usr/bin/security", "find-generic-password", "-s", TEST_KEYCHAIN_SERVICE, "-a", "x", "-w"];
    expect(childEnvFor(read).HOME).toBe(userInfo().homedir);
    expect(childEnvFor(read, { HOME: "/elsewhere" }).HOME).toBe(userInfo().homedir);
    expect(childEnvFor(["grep", "-c", "security", "file"]).HOME).toBe(process.env.HOME);
    expect(childEnvFor([process.execPath, "file.ts"]).HOME).toBe(process.env.HOME);
    // A security command the guard refuses (the production service) never gets the real HOME.
    expect(childEnvFor(["/usr/bin/security", "find-generic-password", "-s", "agentic-engine", "-a", "x", "-w"]).HOME).toBe(process.env.HOME);
  });

  test("other programs still run", () => {
    const r = Bun.spawnSync([process.execPath, "-e", "process.stdout.write('ok')"], { stdout: "pipe", stderr: "ignore" });
    expect(new TextDecoder().decode(r.stdout)).toBe("ok");
  });

  test("a program that only takes the word security as an argument still runs", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-grep-"));
    try {
      const file = join(dir, "words.txt");
      writeFileSync(file, "security\nsecurity\nother\n");
      const grep = Bun.spawnSync(["grep", "-c", "security", file], { stdout: "pipe", stderr: "pipe" });
      expect(new TextDecoder().decode(grep.stdout).trim()).toBe("2");
      const viaEnv = Bun.spawnSync(["env", "LC_ALL=C", "grep", "-c", "security", file], { stdout: "pipe", stderr: "pipe" });
      expect(new TextDecoder().decode(viaEnv.stdout).trim()).toBe("2");
      const viaShell = Bun.spawnSync(["sh", "-c", `grep -c security "${file}"`], { stdout: "pipe", stderr: "pipe" });
      expect(new TextDecoder().decode(viaShell.stdout).trim()).toBe("2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    // Every child a test starts preloads the fake; this one runs as production does, without it.
    const r = spawnSyncBunWithoutChildIsolation(script, REPO_ROOT);
    expect(new TextDecoder().decode(r.stderr)).toBe("");
    expect(new TextDecoder().decode(r.stdout)).toBe("true");
  });
});

describe("the fake Keychain has one installer", () => {
  function sources(dir: string): string[] {
    return readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return ["node_modules", "target", "dist"].includes(entry.name) ? [] : sources(path);
      return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  test("only the test preload calls it; besides it, only the two files that define and re-export it name it", () => {
    const naming = ["apps", "packages", "scripts", "test-setup"].flatMap(sources).filter((path) => readFileSync(join(REPO_ROOT, path), "utf8").includes("_installTestKeychain"));
    expect(naming.toSorted()).toEqual([
      "apps/daemon/domains/secrets/cloud-secrets.ts",
      "apps/daemon/domains/secrets/test-keychain.ts",
      "test-setup/child-isolation.ts",
    ]);
    const calls = naming.filter((path) => /(?<!function )_installTestKeychain\(/.test(readFileSync(join(REPO_ROOT, path), "utf8")));
    expect(calls).toEqual(["test-setup/child-isolation.ts"]);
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

describe("every child process a test starts gets the guard, the fake and the temporary home", () => {
  const FIXTURE = join(REPO_ROOT, "test-setup/fixtures/child-spawns-security.fixture.ts");
  const procs: Bun.Subprocess[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const p of procs.splice(0)) {
      p.kill("SIGKILL");
      await p.exited;
    }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  type ChildReport = { guard: boolean; refusal?: string; fake: boolean; home?: string; dataDir?: string };
  const reportOf = (stdout: string): ChildReport => {
    const line = stdout.split("\n").find((l) => l.startsWith("CHILD_ISOLATION "));
    expect(line).toBeDefined();
    return JSON.parse(line!.slice("CHILD_ISOLATION ".length)) as ChildReport;
  };
  const expectIsolated = (seen: ChildReport): void => {
    expect(seen.guard).toBe(true);
    expect(seen.refusal).toMatch(GUARD_ERROR);
    expect(seen.fake).toBe(true);
    expect(seen.home).toBe(process.env.HOME);
    expect(seen.dataDir).toBe(process.env.AGENTIC_DATA_DIR);
  };
  /** A test's own env: no BUN_OPTIONS, no HOME, nothing from this process. */
  const ownEnv = () => ({ PATH: process.env.PATH ?? "" });

  test("a plain bun child given its own env, and that child's own child", async () => {
    const child = Bun.spawnSync([process.execPath, FIXTURE], { env: ownEnv(), stdout: "pipe", stderr: "pipe" });
    expectIsolated(reportOf(new TextDecoder().decode(child.stdout)));
    const grandchild = Bun.spawnSync([process.execPath, FIXTURE, "--grandchild"], { env: ownEnv(), stdout: "pipe", stderr: "pipe" });
    expectIsolated(reportOf(new TextDecoder().decode(grandchild.stdout)));
    const spawned = Bun.spawn({ cmd: ["bun", FIXTURE], env: ownEnv(), stdout: "pipe", stderr: "pipe" });
    procs.push(spawned);
    expectIsolated(reportOf(await new Response(spawned.stdout).text()));
  });

  test("through node:child_process, Bun.$ and new Bun.$.Shell() with an env of their own", async () => {
    expectIsolated(reportOf(execFileSync(process.execPath, [FIXTURE], { env: ownEnv() }).toString()));
    expectIsolated(reportOf(await Bun.$`${process.execPath} ${FIXTURE}`.env(ownEnv()).text()));
    const shell = new Bun.$.Shell();
    shell.env(ownEnv());
    expectIsolated(reportOf(await shell`${process.execPath} ${FIXTURE}`.text()));
  });

  test("the real daemon entry, started the way the process tests start it, never reaches /usr/bin/security", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "child-isolation-daemon-"));
    dirs.push(dataDir);
    const proc = Bun.spawn(["bun", join(REPO_ROOT, "apps/daemon/src/index.ts")], {
      // The process tests' spawn, with an env of the test's own: no BUN_OPTIONS and no HOME, and
      // nothing other test files left in process.env (they change which keys the daemon reads).
      env: { ...ownEnv(), AGENTIC_DATA_DIR: dataDir, AGENTIC_DAEMON_PORT: "0", EMBEDDING_PROVIDER: "none" },
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    const [out, err] = await Promise.all([
      (async () => {
        let text = "";
        const reader = proc.stdout.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return text;
          text += new TextDecoder().decode(value);
          if (text.includes("[daemon] listening on")) {
            proc.kill("SIGTERM");
          }
        }
      })(),
      new Response(proc.stderr).text(),
    ]);
    expect(await proc.exited).toBe(0);
    const log = out + err;
    expect(log).toContain("[daemon] listening on");
    // Unisolated, the startup key lookup spawns /usr/bin/security (on Linux: "spawn failed:
    // ENOENT", reason=cli_not_found). Isolated, the fake answers: no spawn, reason=missing.
    expect(log).not.toContain("security spawn");
    expect(log).not.toContain("[test-guard]");
    expect(log).toContain("ANTHROPIC_API_KEY resolution failed reason=missing");
  }, 30_000);
});
