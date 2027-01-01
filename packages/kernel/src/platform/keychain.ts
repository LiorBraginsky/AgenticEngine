import "./test-isolation-guard.js";
const SECURITY = "/usr/bin/security";

export type KeychainFindProcess = Bun.SyncSubprocess<"pipe", "pipe">;

export function keychainFind(service: string, account: string): KeychainFindProcess {
  return Bun.spawnSync([SECURITY, "find-generic-password", "-s", service, "-a", account, "-w"], { stderr: "pipe" });
}

export async function keychainInteractive(commands: Uint8Array, timeoutMs: number): Promise<number> {
  const proc = Bun.spawn([SECURITY, "-i"], {
    stdin: new ReadableStream({
      start(controller) {
        controller.enqueue(commands);
        controller.close();
      },
    }),
    stdout: "ignore",
    stderr: "ignore",
    timeout: timeoutMs,
  });
  return proc.exited;
}

export async function keychainRemove(service: string, account: string, timeoutMs?: number): Promise<number> {
  const proc = Bun.spawn([SECURITY, "delete-generic-password", "-s", service, "-a", account], {
    stdout: "ignore",
    stderr: "ignore",
    timeout: timeoutMs,
  });
  return proc.exited;
}
