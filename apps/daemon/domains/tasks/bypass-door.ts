import type { TaskMode } from "@agentic/contracts";
import { background, hostEnv, startProcessGroup, type ProcessGroup } from "@agentic/kernel";
import { delimiter } from "node:path";

const PASSED_ENV = ["USER", "LOGNAME", "SHELL", "TMPDIR", "SSH_AUTH_SOCK"];
const SYSTEM_BINS = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

type Group = ProcessGroup<"ignore", "pipe", "pipe">;
export type BypassStart = { ok: true; group: Group } | { ok: false; why: "bypass_off" | "cannot_start" };

export interface BypassDoorDeps {
  mode: () => TaskMode;
  home: string;
  toolFolders: () => readonly string[];
}

export class BypassDoor {
  private readonly running = new Set<Group>();

  constructor(private readonly deps: BypassDoorDeps) {}

  start(argv: readonly string[], cwd: string, extra: Readonly<Record<string, string>> = {}): BypassStart {
    if (this.deps.mode() !== "bypass") return { ok: false, why: "bypass_off" };
    let group: Group;
    try {
      group = startProcessGroup([...argv], { cwd, env: { ...extra, ...this.env() }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    } catch {
      return { ok: false, why: "cannot_start" };
    }
    this.running.add(group);
    background(group.process.exited.finally(() => this.running.delete(group)), "tasks");
    return { ok: true, group };
  }

  async modeChanged(): Promise<void> {
    if (this.deps.mode() === "bypass") return;
    await Promise.all([...this.running].map((group) => group.stop()));
  }

  private env(): Record<string, string> {
    const host = hostEnv();
    const passed = PASSED_ENV.flatMap((name) => (host[name] === undefined ? [] : [[name, host[name]] as const]));
    return { LANG: "en_US.UTF-8", ...Object.fromEntries(passed), HOME: this.deps.home, PATH: [...SYSTEM_BINS, ...this.deps.toolFolders()].join(delimiter) };
  }
}
