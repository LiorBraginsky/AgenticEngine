import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv } from "./daemon-env.js";
import { CHILD_PRELOAD } from "./keychain-guard.js";

const saved = { PATH: process.env.PATH, TZ: process.env.TZ, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
const dirs: string[] = [];
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const place = { home: "/tmp/home", dataDir: "/tmp/home/data", port: 1 };

test("a daemon reads the clock in the time zone of the test, not of the machine", () => {
  process.env.TZ = "Asia/Kolkata";
  const child = Bun.spawnSync([process.execPath, "-e", "process.stdout.write(new Date(0).getHours() + ':' + new Date(0).getMinutes())"], { env: daemonEnv(place), stdout: "pipe", stderr: "inherit" });
  expect(child.stdout.toString()).toBe("5:30");
});

test("a daemon has no uv, no network for models, no key of this machine and the fake Keychain", () => {
  const withUv = mkdtempSync(join(tmpdir(), "daemon-env-uv-"));
  dirs.push(withUv);
  writeFileSync(join(withUv, "uv"), "");
  process.env.PATH = `${withUv}:/usr/bin`;
  process.env.OPENAI_API_KEY = "from-this-machine";
  const env = daemonEnv(place, { BUN_OPTIONS: "--smol" });
  expect(env).toMatchObject({ PATH: "/usr/bin", UV_OFFLINE: "1", HF_HUB_OFFLINE: "1", EMBEDDING_PROVIDER: "none", HOME: place.home, AGENTIC_DATA_DIR: place.dataDir, AGENTIC_DAEMON_PORT: "1" });
  expect(env.OPENAI_API_KEY).toBeUndefined();
  expect(env.BUN_OPTIONS).toBe(`"--preload=${CHILD_PRELOAD}" --smol`);
});
