import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { registerSecret } from "../log/redact.js";

const TOKEN_FILENAME = "auth-token";

export class TokenStore {
  private readonly secret: string;

  constructor(dataDir: string) {
    const tokenPath = join(dataDir, TOKEN_FILENAME);
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    try {
      writeFileSync(tokenPath, hex, { mode: 0o600, flag: "wx" });
      this.secret = hex;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      this.secret = readFileSync(tokenPath, "utf8").trim();
    }
    registerSecret(this.secret);
  }

  token(): string {
    return this.secret;
  }

  private safeEqual(candidate: string): boolean {
    const a = Buffer.from(candidate);
    const b = Buffer.from(this.secret);
    if (b.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  verify(authHeader: string | undefined | null): boolean {
    if (!authHeader) return false;
    const PREFIX = "Bearer ";
    if (!authHeader.startsWith(PREFIX)) return false;
    return this.safeEqual(authHeader.slice(PREFIX.length));
  }

  verifyToken(raw: string | undefined | null): boolean {
    if (!raw) return false;
    return this.safeEqual(raw);
  }
}
