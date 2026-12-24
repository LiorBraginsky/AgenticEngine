import { background, hostPlatform, ownProcessId, startProcess } from "@agentic/kernel";

export interface AwakeProcess {
  exited: Promise<unknown>;
  kill(): void;
}

export interface KeepAwakeDeps {
  wanted: () => boolean;
  platform?: NodeJS.Platform;
  start?: (argv: string[]) => AwakeProcess;
}

const ONLY_ON_POWER_AND_WHILE_WE_LIVE = ["/usr/bin/caffeinate", "-s", "-w", String(ownProcessId())];

export class KeepAwake {
  private busy = false;
  private held: AwakeProcess | undefined;

  constructor(private readonly deps: KeepAwakeDeps) {}

  tasksWork(busy: boolean): void {
    this.busy = busy;
    this.settle();
  }

  settingsChanged(): void {
    this.settle();
  }

  private settle(): void {
    if (this.busy && this.deps.wanted()) this.hold();
    else this.release();
  }

  private hold(): void {
    if (this.held !== undefined || (this.deps.platform ?? hostPlatform()) !== "darwin") return;
    try {
      const held = (this.deps.start ?? quiet)(ONLY_ON_POWER_AND_WHILE_WE_LIVE);
      this.held = held;
      background(held.exited.then(() => { if (this.held === held) this.held = undefined; }), "tasks/keep-awake");
    } catch (err) {
      console.error("[tasks] this Mac may fall asleep while tasks work:", err instanceof Error ? err.name : "non-Error thrown");
    }
  }

  private release(): void {
    const held = this.held;
    this.held = undefined;
    held?.kill();
  }
}

export const quiet = (argv: string[]): AwakeProcess => startProcess(argv, { stdout: "ignore", stderr: "ignore", env: {} });
