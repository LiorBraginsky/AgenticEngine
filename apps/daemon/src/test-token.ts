/**
 * Test support: the auth token a daemon test sends is made here, in memory, and written to the
 * data folder before the daemon starts, so the daemon's own TokenStore reads it from there.
 * A test then sends the value it holds, never one read back from a file.
 */
import { join } from "node:path";
import { pathExists, writeFileAtomic } from "@agentic/kernel";

/** The file TokenStore reads (packages/kernel/src/auth/token-store.ts); test-token.test.ts proves they agree. */
const TOKEN_FILE = "auth-token";

/** Makes a fresh token (32 random bytes as hex), writes it to `<dataDir>/auth-token` (0o600) and returns it. Call before the daemon starts. */
export function seedTestToken(dataDir: string): string {
  const path = join(dataDir, TOKEN_FILE);
  // Like TokenStore's own create: never over a file that is already there.
  if (pathExists(path)) throw new Error("seedTestToken: a token file is already in this data folder");
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  writeFileAtomic(path, token, { mode: 0o600, temp: "fixed" });
  return token;
}
