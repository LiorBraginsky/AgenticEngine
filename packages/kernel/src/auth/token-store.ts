import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { registerSecret } from "../log/redact.js";

const TOKEN_FILENAME = "auth-token";
const TOKEN_FORM = /^[0-9a-f]{64}$/i;

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

function savedToken(path: string): string | undefined {
  const text = readFileSync(path, "utf8").trim();
  return TOKEN_FORM.test(text) ? text : undefined;
}

function placeNew(temp: string, path: string, token: string): void {
  try {
    linkSync(temp, path);
  } catch (err) {
    if (codeOf(err) === "EEXIST") throw err;
    writeFileSync(path, token, { mode: 0o600, flag: "wx" });
  }
}

function mintToken(path: string, place: (temp: string, path: string, token: string) => void): string {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const temp = `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    writeFileSync(temp, token, { mode: 0o600, flag: "wx" });
    place(temp, path, token);
  } finally {
    rmSync(temp, { force: true });
  }
  return token;
}

function firstToken(path: string): string {
  try {
    return mintToken(path, placeNew);
  } catch (err) {
    if (codeOf(err) !== "EEXIST") throw err;
    return savedToken(path) ?? mintToken(path, renameSync);
  }
}

function openToken(path: string): string {
  try {
    return savedToken(path) ?? mintToken(path, renameSync);
  } catch (err) {
    if (codeOf(err) !== "ENOENT") throw err;
    return firstToken(path);
  }
}

export class TokenStore {
  private readonly secret: string;

  constructor(dataDir: string) {
    this.secret = openToken(join(dataDir, TOKEN_FILENAME));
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
