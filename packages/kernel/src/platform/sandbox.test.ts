import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSandboxOn, sandboxProfile, type Sandbox, type SandboxOptions } from "./sandbox.js";

let root: string;
let home: string;
let dataDir: string;
let work: string;
let jobHome: string;
let tmp: string;
let engine: ReturnType<typeof Bun.serve>;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "sandbox-test-")));
  home = folder("home");
  dataDir = folder("home/.engine");
  work = folder("home/demo");
  jobHome = folder("home/.engine/job/home");
  tmp = folder("home/.engine/job/tmp");
  engine = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("engine") });
});
afterEach(async () => {
  await engine.stop(true);
  rmSync(root, { recursive: true, force: true });
});

function folder(name: string): string {
  mkdirSync(join(root, name), { recursive: true });
  return join(root, name);
}

const BLOCKS = {
  writes_outside: '*"/outside-"*written*|*"/check-"*written*) exit 1 ;;',
  reads_outside: '*"/outside-"*planted*|*"/check-"*planted*) exit 1 ;;',
  reaches_engine: "*/nc*) exit 1 ;;",
  sees_processes: "*/pgrep*) exit 1 ;;",
} as const;

function fakeExec(blocks: readonly string[], first = ""): string {
  const path = join(root, "sandbox-exec");
  writeFileSync(path, `#!/bin/sh\n${first}\nwhile [ "$1" != "--" ]; do shift; done\nshift\ncase "$*" in\n${blocks.join("\n")}\nesac\nexec "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

const open = (sandboxExec: string, platform: NodeJS.Platform = "darwin") => openSandboxOn({ platform, sandboxExec, home, dataDir, enginePort: engine.port! });

async function opened(sandboxExec = fakeExec(Object.values(BLOCKS))): Promise<Sandbox> {
  const result = await open(sandboxExec);
  if (!result.ok) throw new Error(result.problem);
  return result.sandbox;
}

async function outputOf(sandbox: Sandbox, argv: string[], over: Partial<SandboxOptions> = {}): Promise<{ code: number; out: string }> {
  const started = sandbox.runSandboxed(argv, { work, home: jobHome, tmp, toolFolders: [], internet: false, ...over });
  if (!started.ok) throw new Error(started.why);
  const { process: child } = started.group;
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out: out + err };
}

describe("the profile", () => {
  const all = [false, true].flatMap((internet) => [false, true].map((port) => ({ internet, port, text: sandboxProfile({ tools: 2, parents: 2, internet, port }) })));

  test("denies by default and names no Keychain service", () => {
    for (const { text } of all) {
      expect(text).toStartWith("(version 1)\n(deny default)\n");
      expect(text).not.toMatch(/SecurityServer|securityd|trustd|\(allow default\)|\(allow mach-lookup\)|\/Users/);
      expect(text.match(/global-name "[^"]+"/g)).toEqual([
        'global-name "com.apple.system.opendirectoryd.libinfo"',
        'global-name "com.apple.system.notification_center"',
        'global-name "com.apple.system.logger"',
      ]);
    }
  });

  test("has every closing rule, after everything it allows", () => {
    for (const { text } of all) {
      const reopened = text.indexOf('(allow file-read* file-write* (subpath (param "HOME")) (subpath (param "TMP")))');
      const parents = text.indexOf('(allow file-read-metadata (literal (param "PARENT0")) (literal (param "PARENT1")))');
      expect(parents).toBeGreaterThan(text.indexOf('(deny file-read* file-write* (subpath (param "DATA")))'));
      const lastAllow = text.lastIndexOf("(allow file", parents - 1);
      for (const rule of [
        '(subpath (string-append (param "WORK") "/.git/hooks"))',
        '(literal (string-append (param "WORK") "/.git/config"))',
        '(literal (string-append (param "WORK") "/.git/config.worktree"))',
        '(literal (string-append (param "WORK") "/.git/commondir"))',
        '(literal (string-append (param "WORK") "/HEAD"))',
        '(deny file-write-unlink (literal (string-append (param "WORK") "/.git")) (literal (param "WORK")))',
        '(deny file-read* file-write* (subpath (param "DATA")))',
      ]) {
        expect(text.indexOf(rule)).toBeGreaterThan(lastAllow);
        expect(text.indexOf(rule)).toBeLessThan(reopened);
      }
      expect(text.indexOf('(deny file-write-unlink (literal (param "HOME")) (literal (param "TMP")))')).toBeGreaterThan(reopened);
      expect(text.indexOf("(deny process-info* (target others))")).toBeGreaterThan(text.indexOf("(allow process-info*"));
    }
  });

  test("opens port 443 over IPv4 and DNS only with the internet, and local ports never, except the one that was given", () => {
    for (const { internet, port, text } of all) {
      const network = text.split("\n").filter((line) => line.includes("network"));
      expect(network).toEqual([
        ...(internet ? ['(allow network-outbound (remote tcp4 "*:443"))', '(allow network-outbound (literal "/private/var/run/mDNSResponder"))'] : []),
        '(deny network-outbound (remote ip "localhost:*"))',
        ...(port
          ? [
              '(allow network-bind (local tcp (string-append "localhost:" (param "DEVPORT"))))',
              '(allow network-inbound (local tcp (string-append "localhost:" (param "DEVPORT"))))',
              '(allow network-outbound (remote tcp (string-append "localhost:" (param "DEVPORT"))))',
            ]
          : []),
      ]);
    }
  });

  test("its brackets are balanced", () => {
    for (const { text } of all) expect(text.split("(").length).toBe(text.split(")").length);
  });
});

describe("the check at start", () => {
  test("off macOS there is no door", async () => {
    expect(await open(fakeExec(Object.values(BLOCKS)), "linux")).toEqual({ ok: false, problem: "not_macos" });
  });

  test("a sandbox that holds everything opens the door", async () => {
    expect((await open(fakeExec(Object.values(BLOCKS)))).ok).toBe(true);
  });

  for (const leak of Object.keys(BLOCKS) as (keyof typeof BLOCKS)[]) {
    test(`a sandbox with one leak opens nothing: ${leak}`, async () => {
      const others = Object.entries(BLOCKS).filter(([name]) => name !== leak).map(([, block]) => block);
      expect(await open(fakeExec(others))).toEqual({ ok: false, problem: leak });
    });
  }

  test("a leak of Engine's own folder is found, and the check leaves nothing in it", async () => {
    const onlyOutside = [BLOCKS.writes_outside.replace(/\|.*check-"\*written\*/, ""), BLOCKS.reads_outside, BLOCKS.reaches_engine, BLOCKS.sees_processes];
    expect(await open(fakeExec(onlyOutside))).toEqual({ ok: false, problem: "writes_outside" });
    expect(await open(fakeExec([BLOCKS.writes_outside, BLOCKS.reads_outside.replace(/\|.*check-"\*planted\*/, ""), BLOCKS.reaches_engine, BLOCKS.sees_processes]))).toEqual({ ok: false, problem: "reads_outside" });
    expect(readdirSync(join(dataDir, "task-work"))).toEqual([]);
  });

  test("a leak only with the internet allowed is found too", async () => {
    const exec = fakeExec([BLOCKS.writes_outside, BLOCKS.reads_outside, BLOCKS.sees_processes, '*/nc*) [ -n "$internet" ] || exit 1 ;;'], 'case "$2" in *":443"*) internet=1 ;; esac');
    expect(await open(exec)).toEqual({ ok: false, problem: "reaches_engine" });
  });

  test("a sandbox that refuses every command, or is not there, is not taken for a safe one", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await open(fakeExec([], "exit 65"))).toEqual({ ok: false, problem: "cannot_run" });
      expect(await open(join(root, "nothing"))).toEqual({ ok: false, problem: "cannot_run" });
    } finally {
      log.mockRestore();
    }
  });
});

describe("running a command", () => {
  test("the command goes as separate arguments, the paths as parameters", async () => {
    const seen = join(root, "seen");
    const sandbox = await opened(fakeExec(Object.values(BLOCKS), `for a in "$@"; do printf '%s\\0' "$a"; done > '${seen}'`));
    const tools = folder("tools (1)");
    const argv = ["/bin/echo", "a b", "$(id)", ";", "--"];
    expect(await outputOf(sandbox, argv, { toolFolders: [tools], port: 4321 })).toEqual({ code: 0, out: "a b $(id) ; --\n" });
    const args = readFileSync(seen, "utf8").split("\0").slice(0, -1);
    expect(args.slice(0, 2)).toEqual(["-p", sandboxProfile({ tools: 1, parents: 2, internet: false, port: true })]);
    expect(args.slice(2)).toEqual(["-D", `WORK=${work}`, "-D", `DATA=${dataDir}`, "-D", `HOME=${jobHome}`, "-D", `TMP=${tmp}`, "-D", `PARENT0=${join(dataDir, "job")}`, "-D", `PARENT1=${dataDir}`, "-D", `TOOL0=${tools}`, "-D", "DEVPORT=4321", "--", ...argv]);
  });

  test("the environment is built: nothing of Engine's own is in it, and home is the folder made for the command", async () => {
    process.env["SANDBOX_TEST_SECRET"] = "x";
    try {
      const { out } = await outputOf(await opened(), ["/usr/bin/env"], { env: { GIT_AUTHOR_NAME: "Someone", HOME: "/elsewhere", PATH: "/elsewhere" } });
      const env = Object.fromEntries(out.trim().split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
      expect(env).toMatchObject({ HOME: jobHome, TMPDIR: tmp, GIT_AUTHOR_NAME: "Someone" });
      expect(env["PATH"]).toStartWith("/Applications/Xcode.app/");
      expect(env).not.toHaveProperty("SANDBOX_TEST_SECRET");
    } finally {
      delete process.env["SANDBOX_TEST_SECRET"];
    }
  });

  test("a path that is relative, a link, missing or too wide is refused, and nothing starts", async () => {
    const sandbox = await opened();
    const link = join(root, "link");
    symlinkSync(work, link);
    const mark = join(work, "mark");
    const refused = (over: Partial<SandboxOptions>) => sandbox.runSandboxed(["/usr/bin/touch", mark], { work, home: jobHome, tmp, toolFolders: [], internet: false, ...over });
    for (const bad of ["home/demo", ".", "", link, `${work}/`, `${work}/../demo`, join(root, "missing"), "/", root, home, dataDir]) {
      expect([bad, refused({ work: bad })]).toEqual([bad, { ok: false, why: "bad_path" }]);
      expect([bad, refused({ home: bad })]).toEqual([bad, { ok: false, why: "bad_path" }]);
      expect([bad, refused({ tmp: bad })]).toEqual([bad, { ok: false, why: "bad_path" }]);
      expect([bad, refused({ toolFolders: [bad] })]).toEqual([bad, { ok: false, why: "bad_path" }]);
    }
    expect(refused({ toolFolders: [folder("a:b")] })).toEqual({ ok: false, why: "bad_path" });
    for (const bad of [work, folder("home/demo/inside")]) {
      expect(refused({ home: bad })).toEqual({ ok: false, why: "bad_path" });
      expect(refused({ tmp: bad })).toEqual({ ok: false, why: "bad_path" });
    }
    for (const [badHome, badTmp] of [[tmp, jobHome], [folder("home/.engine/job"), tmp], [jobHome, folder("home/.engine/other/tmp")], [folder("home/.engine/home"), folder("home/.engine/tmp")]] as const) {
      expect(refused({ home: badHome, tmp: badTmp })).toEqual({ ok: false, why: "bad_path" });
    }
    for (const bad of [jobHome, folder("home/.engine/other")]) {
      expect(refused({ work: bad })).toEqual({ ok: false, why: "bad_path" });
      expect(refused({ toolFolders: [bad] })).toEqual({ ok: false, why: "bad_path" });
    }
    expect(refused({ cwd: tmp })).toEqual({ ok: false, why: "bad_path" });
    for (const port of [0, 80, 70_000, 1.5, engine.port!]) expect(refused({ port })).toEqual({ ok: false, why: "bad_port" });
    for (const argv of [[], [""], ["/bin/echo", "a\0b"]]) {
      expect(sandbox.runSandboxed(argv, { work, home: jobHome, tmp, toolFolders: [], internet: false })).toEqual({ ok: false, why: "bad_command" });
    }
    expect(existsSync(mark)).toBe(false);
  });
});

describe("a command that cannot start", () => {
  const start = (sandbox: Sandbox) => sandbox.runSandboxed(["/bin/echo"], { work, home: jobHome, tmp, toolFolders: [], internet: false });

  test("is refused with a reason, not thrown", async () => {
    const exec = fakeExec(Object.values(BLOCKS));
    const sandbox = await opened(exec);
    rmSync(exec);
    expect(start(sandbox)).toEqual({ ok: false, why: "cannot_start" });
  });

  test("a data folder that is gone is not blamed on the work folder", async () => {
    const sandbox = await opened();
    rmSync(dataDir, { recursive: true });
    expect(start(sandbox)).toEqual({ ok: false, why: "cannot_start" });
  });
});

describe.if(process.platform === "darwin")("the real sandbox of this Mac", () => {
  const real = async (): Promise<Sandbox> => opened("/usr/bin/sandbox-exec");

  test("the check passes, and a command works in the folder and nowhere else", async () => {
    const sandbox = await real();
    writeFileSync(join(home, "private.txt"), "private words");
    writeFileSync(join(dataDir, "memory"), "private words");
    writeFileSync(join(dataDir, "job", "run.json"), "private words");
    expect((await outputOf(sandbox, ["/usr/bin/touch", join(work, "new")])).code).toBe(0);
    expect(existsSync(join(work, "new"))).toBe(true);
    for (const own of [jobHome, tmp]) {
      expect((await outputOf(sandbox, ["/usr/bin/touch", join(own, "new")])).code).toBe(0);
      expect((await outputOf(sandbox, ["/bin/realpath", own])).out.trim()).toBe(own);
    }
    for (const closed of [join(home, "private.txt"), join(dataDir, "memory"), join(dataDir, "job", "run.json")]) {
      expect((await outputOf(sandbox, ["/bin/cat", closed])).out).not.toContain("private words");
      expect((await outputOf(sandbox, ["/usr/bin/touch", `${closed}-2`])).code).not.toBe(0);
    }
  });

  test("git works, but its hooks and settings, and the folder itself, stay as they were", async () => {
    const sandbox = await real();
    const env = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
    expect(await Bun.spawn(["git", "init", "-q", work], { stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
    writeFileSync(join(work, "a"), "a");
    expect((await outputOf(sandbox, ["git", "add", "a"], { env })).code).toBe(0);
    expect((await outputOf(sandbox, ["git", "commit", "-qm", "a"], { env })).code).toBe(0);
    for (const target of [".git/hooks/pre-commit", ".git/commondir", ".git/config.worktree", "HEAD", ".git/COMMONDIR", ".git/Config.Worktree", "head"]) {
      expect((await outputOf(sandbox, ["/usr/bin/touch", join(work, target)])).code).not.toBe(0);
    }
    expect((await outputOf(sandbox, ["git", "config", "core.hooksPath", "x"], { env })).code).not.toBe(0);
    expect((await outputOf(sandbox, ["/bin/mv", join(work, ".git"), join(work, "old")])).code).not.toBe(0);
    expect((await outputOf(sandbox, ["/bin/mv", work, join(tmp, "moved")])).code).not.toBe(0);
    expect((await outputOf(sandbox, ["/bin/mv", tmp, join(work, "moved")])).code).not.toBe(0);
  });

  test("a command gets no open file of Engine and no terminal", async () => {
    const sandbox = await real();
    const closeAll = "for n in 3 4 5 6 7 8 9; do eval \"exec $n>&-\"; done; exec /bin/ls /dev/fd";
    const plain = Bun.spawn(["/bin/sh", "-c", closeAll], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const own = (await new Response(plain.stdout).text()).trim().split(/\s+/);
    await plain.exited;
    expect(own).toContain("2");
    expect(own.filter((fd) => Number(fd) > 9)).toEqual([]);
    expect((await outputOf(sandbox, ["/bin/ls", "/dev/fd"])).out.trim().split(/\s+/)).toEqual(own);
    expect((await outputOf(sandbox, ["/bin/dd", "if=/dev/tty", "of=/dev/null", "count=0"])).code).not.toBe(0);
  });
});
