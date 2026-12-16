/**
 * Host signals for the hard blocks (ADR-0022 §3, spec proactivity-speak-first D4).
 *
 * No camera, no new OS permission. On macOS this reads only the lock state, with an argument
 * array (never a shell string): `ioreg -n Root -d1 -a` lists the console sessions, and a locked
 * screen carries `CGSSessionScreenIsLocked = true`. Every other signal is "unknown" until it has a
 * detector, which keeps speech blocked (fail closed).
 */
import { unknownSignals, type HostSignals } from "./policy.js";

export interface SignalSource {
  read(): Promise<HostSignals>;
}

/** A source that knows nothing: every check unknown (non-Mac hosts, tests). */
export const UNKNOWN_SIGNALS: SignalSource = { read: async () => unknownSignals() };

/**
 * `ioreg -n Root -d1 -a` output → lock state. The key is present (true) while locked and usually
 * absent while unlocked, so: locked if the key is true anywhere; clear only on a positive sign of
 * an unlocked session on the console (the key false, or a session with kCGSSessionOnConsoleKey
 * true and no lock key); unknown otherwise, so a macOS that stops publishing these fails closed.
 */
export function parseIoregLock(xml: string): "clear" | "blocked" | "unknown" {
  if (/<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(xml)) return "blocked";
  if (/<key>CGSSessionScreenIsLocked<\/key>\s*<false\s*\/>/.test(xml)) return "clear";
  if (/<key>IOConsoleUsers<\/key>/.test(xml) && /<key>kCGSSessionOnConsoleKey<\/key>\s*<true\s*\/>/.test(xml)) return "clear";
  return "unknown";
}

export type RunCommand = (argv: readonly string[], timeoutMs: number) => Promise<string | undefined>;

/** Run argv (no shell) and return stdout, or undefined on any failure or timeout. */
export const runCommand: RunCommand = async (argv, timeoutMs) => {
  try {
    const proc = Bun.spawn([...argv], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: timeoutMs });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? out : undefined;
  } catch {
    return undefined;
  }
};

export const IOREG_ARGV = ["/usr/sbin/ioreg", "-n", "Root", "-d1", "-a"] as const;

export class MacSignalSource implements SignalSource {
  private readonly run: RunCommand;
  constructor(run: RunCommand = runCommand) {
    this.run = run;
  }

  async read(): Promise<HostSignals> {
    const signals = unknownSignals();
    const out = await this.run(IOREG_ARGV, 2000);
    signals.locked = out === undefined ? "unknown" : parseIoregLock(out);
    return signals;
  }
}

/** `platform` is the host platform name, as the composition root reads it. */
export function defaultSignalSource(platform: string): SignalSource {
  return platform === "darwin" ? new MacSignalSource() : UNKNOWN_SIGNALS;
}
