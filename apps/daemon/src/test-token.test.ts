import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { seedTestToken } from "./test-token.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("a seeded token is the one TokenStore reads, in an owner-only file", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "seed-token-"));
  dirs.push(dataDir);
  const token = seedTestToken(dataDir);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(new TokenStore(dataDir).token()).toBe(token);
  expect(statSync(join(dataDir, "auth-token")).mode & 0o777).toBe(0o600);
});

test("seeding twice into one data folder throws and keeps the first token", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "seed-token-"));
  dirs.push(dataDir);
  const token = seedTestToken(dataDir);
  expect(() => seedTestToken(dataDir)).toThrow();
  expect(new TokenStore(dataDir).token()).toBe(token);
});
