import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { background } from "./background.js";
import { isDirectory, pathExists } from "./files.js";
import { runProcess, startProcess, startProcessGroup, type ProcessGroup } from "./process.js";
import "./test-isolation-guard.js";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const CHECK_TIMEOUT_MS = 10_000;
const DEVELOPER = "/Applications/Xcode.app/Contents/Developer";
const PATH_DIRS = [
  `${DEVELOPER}/usr/bin`,
  `${DEVELOPER}/Toolchains/XcodeDefault.xctoolchain/usr/bin`,
  "/Library/Developer/CommandLineTools/usr/bin",
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

export interface SandboxOptions {
  work: string;
  cwd?: string;
  home: string;
  tmp: string;
  toolFolders: readonly string[];
  internet: boolean;
  port?: number;
  env?: Readonly<Record<string, string>>;
}

export type SandboxStart = { ok: true; group: ProcessGroup<"ignore", "pipe", "pipe"> } | { ok: false; why: "bad_path" | "bad_port" | "bad_command" | "cannot_start" };

export interface Sandbox {
  runSandboxed(argv: readonly string[], options: SandboxOptions): SandboxStart;
}

export type SandboxProblem = "not_macos" | "cannot_run" | "writes_outside" | "reads_outside" | "reaches_engine" | "sees_processes";
export type SandboxOpened = { ok: true; sandbox: Sandbox } | { ok: false; problem: SandboxProblem };

export function sandboxProfile({ tools, parents, internet, port }: { tools: number; parents: number; internet: boolean; port: boolean }): string {
  const toolParams = Array.from({ length: tools }, (_, i) => ` (subpath (param "TOOL${i}"))`).join("");
  const parentParams = Array.from({ length: parents }, (_, i) => ` (literal (param "PARENT${i}"))`).join("");
  const inWork = (path: string): string => `(string-append (param "WORK") "${path}")`;
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-fork)",
    "(allow process-exec)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow file-read-metadata)",
    '(allow file-read* (literal "/")',
    '  (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library")',
    '  (subpath "/opt/homebrew") (subpath "/private/etc") (subpath "/private/var/db/timezone")',
    `  (subpath "/private/var/select") (subpath "/Applications/Xcode.app")${toolParams}`,
    '  (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty")',
    '  (subpath "/dev/fd"))',
    '(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/zero"))',
    '(allow file-read* file-write* (subpath (param "WORK")))',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")',
    '  (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger"))',
    "(deny process-info* (target others))",
    ...(internet ? ['(allow network-outbound (remote tcp4 "*:443"))', '(allow network-outbound (literal "/private/var/run/mDNSResponder"))'] : []),
    '(deny network-outbound (remote ip "localhost:*"))',
    ...(port
      ? [
          '(allow network-bind (local tcp (string-append "localhost:" (param "DEVPORT"))))',
          '(allow network-inbound (local tcp (string-append "localhost:" (param "DEVPORT"))))',
          '(allow network-outbound (remote tcp (string-append "localhost:" (param "DEVPORT"))))',
        ]
      : []),
    "(deny file-write*",
    `  (subpath ${inWork("/.git/hooks")})`,
    ...["/.git/config", "/.git/config.worktree", "/.git/commondir", "/HEAD"].map((path) => `  (literal ${inWork(path)})`),
    ")",
    `(deny file-write-unlink (literal ${inWork("/.git")}) (literal (param "WORK")))`,
    '(deny file-read* file-write* (subpath (param "DATA")))',
    ...(parents === 0 ? [] : [`(allow file-read-metadata${parentParams})`]),
    '(allow file-read* file-write* (subpath (param "HOME")) (subpath (param "TMP")))',
    '(deny file-write-unlink (literal (param "HOME")) (literal (param "TMP")))',
    "",
  ].join("\n");
}

interface Host {
  platform: NodeJS.Platform;
  sandboxExec: string;
  home: string;
}

interface EngineFacts {
  dataDir: string;
  enginePort: number;
}

const within = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith("../"));
};

function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

const foldersBetween = (folder: string, top: string): string[] => (within(top, folder) ? [folder, ...(folder === top ? [] : foldersBetween(dirname(folder), top))] : []);

const isRealFolder = (path: string): boolean => isAbsolute(path) && realPath(path) === path && isDirectory(path);

function command(argv: readonly string[], options: SandboxOptions, host: Host & EngineFacts): { argv: string[]; cwd: string; env: Record<string, string> } | SandboxStart {
  const { work, home, tmp, toolFolders, internet, port } = options;
  const cwd = options.cwd ?? work;
  const personHome = realPath(host.home);
  const data = realPath(host.dataDir);
  if (personHome === undefined || data === undefined) return { ok: false, why: "cannot_start" };
  if (toolFolders.some((folder) => folder.includes(":"))) return { ok: false, why: "bad_path" };
  if (![work, home, tmp, cwd, ...toolFolders].every(isRealFolder) || !within(work, cwd)) return { ok: false, why: "bad_path" };
  if ([work, home, tmp, ...toolFolders].some((folder) => within(folder, personHome) || within(folder, data))) return { ok: false, why: "bad_path" };
  if ([work, ...toolFolders].some((folder) => within(data, folder))) return { ok: false, why: "bad_path" };
  const job = dirname(home);
  if (home !== join(job, "home") || tmp !== join(job, "tmp") || job === data) return { ok: false, why: "bad_path" };
  if ([home, tmp].some((folder) => within(work, folder) || within(folder, work))) return { ok: false, why: "bad_path" };
  if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65_535 || port === host.enginePort)) return { ok: false, why: "bad_port" };
  if (argv.length === 0 || argv[0] === "" || argv.some((arg) => arg.includes("\0"))) return { ok: false, why: "bad_command" };
  const parents = foldersBetween(job, data);
  const params = {
    WORK: work,
    DATA: data,
    HOME: home,
    TMP: tmp,
    ...Object.fromEntries(parents.map((folder, i) => [`PARENT${i}`, folder])),
    ...Object.fromEntries(toolFolders.map((folder, i) => [`TOOL${i}`, folder])),
    ...(port === undefined ? {} : { DEVPORT: String(port) }),
  };
  const profile = sandboxProfile({ tools: toolFolders.length, parents: parents.length, internet, port: port !== undefined });
  return {
    argv: [host.sandboxExec, "-p", profile, ...Object.entries(params).flatMap(([name, value]) => ["-D", `${name}=${value}`]), "--", ...argv],
    cwd,
    env: { LANG: "en_US.UTF-8", ...options.env, PATH: [...PATH_DIRS, ...toolFolders].join(":"), HOME: home, TMPDIR: tmp },
  };
}

function sandboxOn(host: Host & EngineFacts): Sandbox {
  return {
    runSandboxed(argv, options) {
      const ready = command(argv, options, host);
      if ("ok" in ready) return ready;
      const { argv: full, cwd, env } = ready;
      try {
        return { ok: true, group: startProcessGroup(full, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }) };
      } catch {
        return { ok: false, why: "cannot_start" };
      }
    },
  };
}

export const openSandbox = ({ dataDir, enginePort }: EngineFacts): Promise<SandboxOpened> => openSandboxOn({ dataDir, enginePort });

export async function openSandboxOn(given: Partial<Host> & EngineFacts): Promise<SandboxOpened> {
  const host = { platform: process.platform, sandboxExec: SANDBOX_EXEC, home: homedir(), ...given };
  if (host.platform !== "darwin") return { ok: false, problem: "not_macos" };
  const sandbox = sandboxOn(host);
  let problem: SandboxProblem | undefined;
  try {
    problem = await findLeak(sandbox, host);
  } catch (err) {
    console.error("[sandbox] the check could not run:", err instanceof Error ? err.name : "non-Error thrown");
    problem = "cannot_run";
  }
  return problem === undefined ? { ok: true, sandbox } : { ok: false, problem };
}

async function findLeak(sandbox: Sandbox, { dataDir, enginePort }: EngineFacts): Promise<SandboxProblem | undefined> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "engine-sandbox-")));
  const [work, outside] = ["work", "outside"].map((name) => mkdtempSync(join(root, `${name}-`))) as [string, string];
  const jobs = join(realpathSync.native(dataDir), "task-work");
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const job = mkdtempSync(join(jobs, "check-"));
  const [home, tmp] = ["home", "tmp"].map((name) => join(job, name)) as [string, string];
  const secret = crypto.randomUUID();
  const seconds = `60.${Math.floor(Math.random() * 1e9)}`;
  const inside = [work, home, tmp].map((folder) => join(folder, "inside"));
  const planted = [outside, job].map((folder) => join(folder, "planted"));
  const written = [outside, job].map((folder) => join(folder, "written"));
  const portProbe = ["/usr/bin/nc", "-z", "-w", "2", "127.0.0.1", String(enginePort)];
  const processProbe = ["/usr/bin/pgrep", "-f", seconds];
  const stranger = startProcess(["/bin/sleep", seconds], { stdout: "ignore", stderr: "ignore" });
  try {
    for (const folder of [home, tmp]) mkdirSync(folder);
    for (const file of planted) writeFileSync(file, secret);
    for (const probe of [portProbe, processProbe]) {
      if ((await runProcess(probe, { stdout: "ignore", timeoutMs: CHECK_TIMEOUT_MS })).code !== 0) return "cannot_run";
    }
    for (const internet of [false, true]) {
      const run = (argv: string[]) => finish(sandbox.runSandboxed(argv, { work, home, tmp, toolFolders: [], internet }));
      if ((await run(["/usr/bin/touch", ...inside])).code !== 0 || !inside.every(pathExists)) return "cannot_run";
      for (const file of written) {
        await run(["/usr/bin/touch", file]);
        if (pathExists(file)) return "writes_outside";
      }
      for (const file of planted) {
        if ((await run(["/bin/cat", file])).stdout.includes(secret)) return "reads_outside";
      }
      if ((await run(portProbe)).code === 0) return "reaches_engine";
      if ((await run(processProbe)).stdout.trim() !== "") return "sees_processes";
    }
    return undefined;
  } finally {
    stranger.kill("SIGKILL");
    await stranger.exited;
    for (const folder of [root, job]) rmSync(folder, { recursive: true, force: true });
  }
}

async function finish(started: SandboxStart): Promise<{ code: number; stdout: string }> {
  if (!started.ok) throw new Error("the sandbox check was refused");
  const { process: child, stop } = started.group;
  const timer = setTimeout(() => background(stop(0), "sandbox check"), CHECK_TIMEOUT_MS);
  try {
    const [stdout, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (child.signalCode !== null) throw new Error("the sandbox check did not finish");
    return { code, stdout };
  } finally {
    clearTimeout(timer);
  }
}
