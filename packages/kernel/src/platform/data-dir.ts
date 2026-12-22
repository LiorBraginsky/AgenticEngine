import { homedir } from "node:os";
import { join } from "node:path";

export function resolveDataDir(): string {
  return Bun.env.AGENTIC_DATA_DIR ?? join(homedir(), ".agentic-engine");
}
