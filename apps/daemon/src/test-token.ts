import { join } from "node:path";
import { pathExists, writeFileAtomic } from "@agentic/kernel";

const TOKEN_FILE = "auth-token";

export function seedTestToken(dataDir: string): string {
  const path = join(dataDir, TOKEN_FILE);
  if (pathExists(path)) throw new Error("seedTestToken: a token file is already in this data folder");
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  writeFileAtomic(path, token, { mode: 0o600, temp: "fixed" });
  return token;
}
