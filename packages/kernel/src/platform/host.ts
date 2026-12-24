import "./test-isolation-guard.js";
import { homedir, tmpdir } from "node:os";

export function hostEnv(): Record<string, string | undefined> {
  return Bun.env;
}

export function homeDir(): string {
  return homedir();
}

export function tempDir(): string {
  return tmpdir();
}

export function hostPlatform(): NodeJS.Platform {
  return process.platform;
}

export function hostExecPath(): string {
  return process.execPath;
}

export function parentProcessId(): number {
  return process.ppid;
}

export function ownProcessId(): number {
  return process.pid;
}
