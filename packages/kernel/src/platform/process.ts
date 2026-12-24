import "./test-isolation-guard.js";
import { background } from "./background.js";

export type Stdio = "pipe" | "ignore";

export type ChildProcess<In extends Stdio = Stdio, Out extends Stdio = Stdio, Err extends Stdio = Stdio> = Bun.Subprocess<In, Out, Err>;

export interface StartOptions<In extends Stdio, Out extends Stdio, Err extends Stdio> {
  cwd?: string;
  env?: Record<string, string>;
  stdin?: In;
  stdout: Out;
  stderr: Err;
  timeout?: number;
}

export function startProcess<const In extends Stdio = "ignore", const Out extends Stdio = Stdio, const Err extends Stdio = Stdio>(
  argv: string[],
  opts: StartOptions<In, Out, Err>,
): ChildProcess<In, Out, Err> {
  return Bun.spawn(argv, opts) as ChildProcess<In, Out, Err>;
}

export interface ProcessGroup<In extends Stdio = Stdio, Out extends Stdio = Stdio, Err extends Stdio = Stdio> {
  process: ChildProcess<In, Out, Err>;
  stop(graceMs?: number): Promise<boolean>;
}

const STOP_GRACE_MS = 2_000;
const KILL_WAIT_MS = 2_000;
const POLL_MS = 20;
const PS_TIMEOUT_MS = 5_000;

export function startProcessGroup<const In extends Stdio = "ignore", const Out extends Stdio = Stdio, const Err extends Stdio = Stdio>(
  argv: string[],
  opts: StartOptions<In, Out, Err>,
): ProcessGroup<In, Out, Err> {
  const child = Bun.spawn(argv, { ...opts, detached: true }) as ChildProcess<In, Out, Err>;
  let stopping: Promise<boolean> | undefined;
  const stop = (graceMs = STOP_GRACE_MS): Promise<boolean> => (stopping ??= stopGroup(child.pid, graceMs));
  background(child.exited.then(() => stop()), "process group");
  return { process: child, stop };
}

async function stopGroup(leader: number, graceMs: number): Promise<boolean> {
  if (!signalGroup(leader, "SIGTERM") || (await groupGone(leader, graceMs))) return true;
  return !signalGroup(leader, "SIGKILL") || (await groupGone(leader, KILL_WAIT_MS));
}

export interface GroupMark {
  leader: number;
  startedAt: string;
}

export async function markGroup(leader: number): Promise<GroupMark | undefined> {
  const ps = Bun.spawn(["/bin/ps", "-o", "pgid=,lstart=", "-p", String(leader)], {
    env: { LC_ALL: "C", TZ: "UTC" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: PS_TIMEOUT_MS,
  });
  const [line] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
  const [, group, startedAt] = /^\s*(\d+)\s+(\S.*\S)\s*$/.exec(line) ?? [];
  return startedAt === undefined || Number(group) !== leader ? undefined : { leader, startedAt };
}

export async function stopMarkedGroup({ leader, startedAt }: GroupMark, graceMs = STOP_GRACE_MS): Promise<boolean> {
  if (!Number.isSafeInteger(leader) || leader <= 1) return false;
  if ((await markGroup(leader))?.startedAt !== startedAt) return false;
  return stopGroup(leader, graceMs);
}

async function groupGone(leader: number, withinMs: number): Promise<boolean> {
  const end = performance.now() + withinMs;
  while (signalGroup(leader, 0)) {
    if (performance.now() >= end) return false;
    await Bun.sleep(POLL_MS);
  }
  return true;
}

function signalGroup(leader: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-leader, signal);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH" || code === "EPERM") return false;
    throw err;
  }
}

export async function runProcess(
  argv: string[],
  opts: { stdout: Stdio; timeoutMs?: number },
): Promise<{ code: number; stdout?: string }> {
  const proc = Bun.spawn(argv, {
    stdout: opts.stdout,
    stderr: "ignore",
    stdin: "ignore",
    ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs }),
  });
  if (opts.stdout === "ignore") return { code: await proc.exited };
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { code, stdout };
}

export function which(exe: string, path?: string): string | null {
  return path === undefined ? Bun.which(exe) : Bun.which(exe, { PATH: path });
}
