import { homedir } from "node:os";
import { join } from "node:path";

/** <dataDir>: AGENTIC_DATA_DIR, else ~/.agentic-engine (mirrored by lib.rs read_auth_token). */
export function resolveDataDir(): string {
  return Bun.env.AGENTIC_DATA_DIR ?? join(homedir(), ".agentic-engine");
}
