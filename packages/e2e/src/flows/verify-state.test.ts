import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { daemonUrl, readAuthToken, readJson, StartedPidSchema } from "../verify/run.js";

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

test("the driver sends the token to its own daemon only: a path that names another host is refused", () => {
  expect(daemonUrl(5123, "/settings?a=1")).toBe("http://127.0.0.1:5123/settings?a=1");
  expect(new URL(daemonUrl(5123, "//evil.example/x")).host).toBe("127.0.0.1:5123");
  for (const path of ["@evil.example/", "9@evil.example/", ".evil.example/", "", "http://evil.example/"]) expect(() => daemonUrl(5123, path)).toThrow("not a path on the test daemon");
});
