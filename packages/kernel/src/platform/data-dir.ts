import "./test-isolation-guard.js";
import { homedir } from "node:os";
import { join } from "node:path";

export function defaultDataDir(home: string): string {
  return join(home, ".agentic-engine");
}

export function resolveDataDir(env: Record<string, string | undefined> = Bun.env): string {
  return env.AGENTIC_DATA_DIR || defaultDataDir(env.HOME || homedir());
}
