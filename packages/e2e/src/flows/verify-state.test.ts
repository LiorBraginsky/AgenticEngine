import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { readAuthToken, readJson, StartedPidSchema } from "../verify/run.js";

const dirs: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), "verify-state-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("the driver sends only a daemon access token: any other content of auth-token is refused", () => {
  const dataDir = scratch();
  const token = "0f".repeat(32);
  writeFileSync(join(dataDir, "auth-token"), `${token}\n`);
  expect(readAuthToken(dataDir)).toBe(token);
  writeFileSync(join(dataDir, "auth-token"), "root:x:0:0");
  expect(() => readAuthToken(dataDir)).toThrow("not a daemon access token");
});

test("a state file of another shape is refused, a missing one is undefined", () => {
  const path = join(scratch(), "state.json");
  expect(readJson(path, StartedPidSchema)).toBeUndefined();
  writeFileSync(path, JSON.stringify({ pid: "1; kill", what: "daemon", marker: "m" }));
  expect(() => readJson(path, StartedPidSchema)).toThrow(z.ZodError);
});
