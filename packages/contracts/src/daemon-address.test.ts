import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_HOST, DAEMON_HTTP_BASE, DAEMON_PORT, DAEMON_WS_URL, parseDaemonPort } from "./index.js";

const repoRoot = join(import.meta.dir, "..", "..", "..");
const fixture = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "daemon-address.json"), "utf8")) as { host: unknown; port: unknown };

describe("daemon address contract", () => {
  test("the constants equal the shared fixture", () => {
    expect(DAEMON_HOST).toBe(fixture.host as string);
    expect(DAEMON_PORT).toBe(fixture.port as number);
    expect(DAEMON_HTTP_BASE).toBe(`http://${String(fixture.host)}:${String(fixture.port)}`);
    expect(DAEMON_WS_URL).toBe(`ws://${String(fixture.host)}:${String(fixture.port)}`);
  });

  test("the Tauri shell's DAEMON_ADDR equals the shared fixture", () => {
    const rust = readFileSync(join(repoRoot, "apps", "overlay", "src-tauri", "src", "sidecar.rs"), "utf8");
    const found = [...rust.matchAll(/pub const DAEMON_ADDR: &str = "([^"]*)";/g)].map((m) => m[1]);
    expect(found).toEqual([`${String(fixture.host)}:${String(fixture.port)}`]);
  });
});

test("parseDaemonPort accepts 0..65535 and rejects the rest", () => {
  expect(parseDaemonPort("0")).toBe(0);
  expect(parseDaemonPort("7777")).toBe(7777);
  expect(parseDaemonPort(undefined)).toBeNull();
  expect(parseDaemonPort("x")).toBeNull();
  expect(parseDaemonPort("70000")).toBeNull();
});
