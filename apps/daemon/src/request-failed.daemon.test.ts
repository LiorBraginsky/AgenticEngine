/**
 * A route that throws inside the real daemon (startDaemon on an ephemeral port): the caller gets
 * a fixed 500 and the error goes to the log through console (`requestFailed` in index.ts), never
 * Bun's own error page.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dataDir: string;
let server: ReturnType<typeof import("./index.js").startDaemon>;
let failKeyStatus = false;
/** This install's token, chosen here and put in place before the daemon starts. */
const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "request-failed-"));
  writeFileSync(join(dataDir, "auth-token"), token, { mode: 0o600 });
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("./index.js");
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    keyStatus: (name) => {
      if (failKeyStatus) throw new Error(`keychain exploded for ${name}`);
      return "missing";
    },
  });
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

test("a route that throws: the caller gets a fixed 500 and the error is logged through console", async () => {
  const url = `http://127.0.0.1:${server.port}/settings`;
  const headers = { authorization: `Bearer ${token}` };
  expect((await fetch(url, { headers })).status).toBe(200);
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  failKeyStatus = true;
  try {
    const res = await fetch(url, { headers });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("internal error");
    expect(lines.some((l) => l.startsWith("[daemon] request failed:") && l.includes("keychain exploded"))).toBe(true);
  } finally {
    failKeyStatus = false;
    spy.mockRestore();
  }
});
