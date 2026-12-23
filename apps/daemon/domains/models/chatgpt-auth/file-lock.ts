import { defaultDataDir, homeDir } from "@agentic/kernel";
import { join } from "node:path";

export { acquireLock } from "@agentic/kernel";

export function chatgptLockPath(service: string, home: string = homeDir()): string {
  return join(defaultDataDir(home), "locks", `${service}.chatgpt-oauth.lock`);
}
