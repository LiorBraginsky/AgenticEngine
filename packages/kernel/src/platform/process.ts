/**
 * The door to child processes. A command is always an argument array, never a shell string, and
 * no door adds a shell. Each door hands its options to Bun.spawn as the caller wrote them: an
 * option left out stays left out (no `env` means the child inherits this process's env, no `cwd`
 * means this process's folder). Bun.spawn is looked up at each call, so a wrapper installed over
 * it later (the test-run Keychain guard) still sees every spawn.
 */

/** How a standard stream is connected: a pipe this process reads or writes, or nothing. */
export type Stdio = "pipe" | "ignore";

/** A running child: Bun's own subprocess, with a stdin writer and stdout/stderr streams for "pipe". */
export type ChildProcess<In extends Stdio = Stdio, Out extends Stdio = Stdio, Err extends Stdio = Stdio> = Bun.Subprocess<In, Out, Err>;

export interface StartOptions<In extends Stdio, Out extends Stdio, Err extends Stdio> {
  cwd?: string;
  /** The child's whole env. Left out: the child inherits this process's env. */
  env?: Record<string, string>;
  /** Left out: "ignore" (Bun's default). */
  stdin?: In;
  stdout: Out;
  stderr: Err;
  /** Bun kills the child (SIGTERM) after this many ms. */
  timeout?: number;
}

/**
 * Starts `argv` with exactly `opts`. Throws Bun's own error at once when the program cannot be
 * started (ENOENT for a missing binary); the exit code comes later through `exited`.
 */
export function startProcess<const In extends Stdio = "ignore", const Out extends Stdio = Stdio, const Err extends Stdio = Stdio>(
  argv: string[],
  opts: StartOptions<In, Out, Err>,
): ChildProcess<In, Out, Err> {
  return Bun.spawn(argv, opts) as ChildProcess<In, Out, Err>;
}

/**
 * Runs `argv` to its end with stdin and stderr ignored. `stdout: "pipe"` reads all of stdout as
 * UTF-8 text alongside the exit; `timeoutMs` makes Bun kill the child (SIGTERM) when it runs
 * longer. Rejects with Bun's own error when the program cannot be started.
 */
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

/** The path of executable `exe` on `path` (default: this process's PATH), or null. */
export function which(exe: string, path?: string): string | null {
  return path === undefined ? Bun.which(exe) : Bun.which(exe, { PATH: path });
}
