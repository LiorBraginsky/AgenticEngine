import { homedir, tmpdir } from "node:os";

/**
 * The door to what the host process knows about itself: its env, home and temp folders, platform,
 * executable and parent. Every accessor reads at the moment it is called, exactly as the runtime
 * read it before; callers decide when to call (at import or per call). Env variable names stay
 * with the callers.
 */

/** The process env: the same live object each call (Bun.env, which is also process.env), not a copy. */
export function hostEnv(): Record<string, string | undefined> {
  return Bun.env;
}

/** The home folder, as `os.homedir()` returns it now. */
export function homeDir(): string {
  return homedir();
}

/** The temp folder, as `os.tmpdir()` returns it now. */
export function tempDir(): string {
  return tmpdir();
}

/** The platform name (`darwin`, `linux`, ...), as `process.platform`. */
export function hostPlatform(): NodeJS.Platform {
  return process.platform;
}

/** The path of the running executable (the bun binary, or the compiled daemon), as `process.execPath`. */
export function hostExecPath(): string {
  return process.execPath;
}

/** This process's parent pid now, as `process.ppid` (it changes when the process is reparented). */
export function parentProcessId(): number {
  return process.ppid;
}
