/**
 * The door to the system Keychain: the `security` command-line tool, by its absolute path (a
 * stripped PATH would turn a bare `security` into ENOENT). The caller names the service and the
 * account; the kernel holds none. Each door hands Bun exactly the argv and options its caller used,
 * logs nothing, and throws Bun's own error when the tool cannot be started; the caller maps it.
 * Bun.spawn and Bun.spawnSync are looked up at each call, so a wrapper installed over them later
 * (the test-run Keychain guard) still sees every call.
 */

const SECURITY = "/usr/bin/security";

/** A finished `find-generic-password -w`: the exit code, stdout (the value) and stderr. */
export type KeychainFindProcess = Bun.SyncSubprocess<"pipe", "pipe">;

/** Reads one item synchronously: `find-generic-password -s service -a account -w`, stderr piped. */
export function keychainFind(service: string, account: string): KeychainFindProcess {
  return Bun.spawnSync([SECURITY, "find-generic-password", "-s", service, "-a", account, "-w"], { stderr: "pipe" });
}

/**
 * Runs `security -i` with `commands` as its whole stdin and stdout/stderr ignored (an error line
 * could quote a command, value included); Bun kills it after `timeoutMs`. Resolves to the exit code.
 * Whatever `commands` holds travels on stdin only, never argv.
 */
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

/** Removes one item: `delete-generic-password -s service -a account`. Resolves to the exit code. */
export async function keychainRemove(service: string, account: string): Promise<number> {
  const proc = Bun.spawn([SECURITY, "delete-generic-password", "-s", service, "-a", account], {
    stdout: "ignore",
    stderr: "ignore",
  });
  return proc.exited;
}
