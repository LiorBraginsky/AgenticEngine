import { afterEach, expect, test } from "bun:test";
import * as os from "node:os";
import { homeDir, hostEnv, hostExecPath, hostPlatform, ownProcessId, parentProcessId, tempDir } from "./host.js";

const KEY = "KERNEL_HOST_TEST_VALUE";
const saved = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
const restore = (name: "HOME" | "TMPDIR"): void => {
  if (saved[name] === undefined) delete process.env[name];
  else process.env[name] = saved[name];
};
afterEach(() => {
  delete process.env[KEY];
  restore("HOME");
  restore("TMPDIR");
});

test("hostEnv is the same live object each call: Bun.env, which is process.env", () => {
  expect(hostEnv()).toBe(hostEnv());
  expect(hostEnv()).toBe(Bun.env);
  expect(hostEnv()).toBe(process.env);
});

test("hostEnv sees a value set or deleted through process.env or Bun.env after it was taken", () => {
  const env = hostEnv();
  process.env[KEY] = "a";
  expect(env[KEY]).toBe("a");
  expect(hostEnv()[KEY]).toBe("a");
  Bun.env[KEY] = "b";
  expect(env[KEY]).toBe("b");
  delete process.env[KEY];
  expect(KEY in env).toBe(false);
  expect(hostEnv()[KEY]).toBeUndefined();
});

test("a value set through hostEnv is seen by process.env and Bun.env", () => {
  hostEnv()[KEY] = "c";
  expect(process.env[KEY]).toBe("c");
  expect(Bun.env[KEY]).toBe("c");
  delete hostEnv()[KEY];
  expect(process.env[KEY]).toBeUndefined();
});

test("homeDir is what os.homedir() returns at the same moment, and follows $HOME as it does", () => {
  expect(homeDir()).toBe(os.homedir());
  process.env.HOME = "/tmp/kernel-host-home-a";
  expect(homeDir()).toBe(os.homedir());
  expect(homeDir()).toBe("/tmp/kernel-host-home-a");
  process.env.HOME = "/tmp/kernel-host-home-b";
  expect(homeDir()).toBe("/tmp/kernel-host-home-b");
});

test("tempDir is what os.tmpdir() returns at the same moment, and follows $TMPDIR", () => {
  expect(tempDir()).toBe(os.tmpdir());
  process.env.TMPDIR = "/tmp/kernel-host-tmp";
  expect(tempDir()).toBe("/tmp/kernel-host-tmp");
  expect(tempDir()).toBe(os.tmpdir());
});

test("hostPlatform, hostExecPath and parentProcessId are the runtime's own values", () => {
  expect(hostPlatform()).toBe(process.platform);
  expect(hostExecPath()).toBe(process.execPath);
  expect(parentProcessId()).toBe(process.ppid);
  expect(ownProcessId()).toBe(process.pid);
});
