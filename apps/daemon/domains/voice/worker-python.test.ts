import "../../../../test-setup/require-isolation.js";
import { expect, test } from "bun:test";
import { resolve } from "node:path";

const WORKER_DIR = resolve(import.meta.dir, "../../../../packages/voice-worker");

test("voice worker Python tests pass", async () => {
  const proc = Bun.spawn(["python3", "-m", "unittest", "test_protocol"], {
    cwd: WORKER_DIR,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    stdout: "ignore",
    stderr: "pipe",
  });
  try {
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (code !== 0) console.error(err.slice(-4000));
    expect(code).toBe(0);
    expect(err).toMatch(/\nOK\s*$/);
  } finally {
    proc.kill();
  }
}, 120_000);
