import { runProcess } from "@agentic/kernel";
import { unknownSignals, type HostSignals } from "./policy.js";

export interface SignalSource {
  read(): Promise<HostSignals>;
}

export const UNKNOWN_SIGNALS: SignalSource = { read: async () => unknownSignals() };

export function parseIoregLock(xml: string): "clear" | "blocked" | "unknown" {
  if (/<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(xml)) return "blocked";
  if (/<key>CGSSessionScreenIsLocked<\/key>\s*<false\s*\/>/.test(xml)) return "clear";
  if (/<key>IOConsoleUsers<\/key>/.test(xml) && /<key>kCGSSessionOnConsoleKey<\/key>\s*<true\s*\/>/.test(xml)) return "clear";
  return "unknown";
}

export type RunCommand = (argv: readonly string[], timeoutMs: number) => Promise<string | undefined>;

export const runCommand: RunCommand = async (argv, timeoutMs) => {
  try {
    const { code, stdout } = await runProcess([...argv], { stdout: "pipe", timeoutMs });
    return code === 0 ? stdout : undefined;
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

export function defaultSignalSource(platform: string): SignalSource {
  return platform === "darwin" ? new MacSignalSource() : UNKNOWN_SIGNALS;
}
