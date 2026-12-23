import "./test-isolation-guard.js";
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
