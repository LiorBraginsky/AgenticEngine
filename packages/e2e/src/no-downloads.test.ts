/**
 * An L1 daemon (throwaway HOME) never reaches `uv`, so no `bun test` run downloads voice packages
 * or models from the network. Choosing a voice model makes the daemon run `uv run ...
 * snapshot_download`; here a stand-in `uv` sits first on the test's own PATH and records any run.
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrowser, Engine, waitFor } from "./harness.js";

const MODEL = "holos-uk";
const T = 60_000;

afterAll(async () => {
  await closeBrowser();
});

test("a voice model download in an L1 daemon never runs uv", async () => {
  const bin = mkdtempSync(join(tmpdir(), "e2e-fake-uv-"));
  const marker = join(bin, "uv-ran");
  writeFileSync(join(bin, "uv"), `#!/bin/sh\necho "$@" >> "${marker}"\nexit 0\n`);
  chmodSync(join(bin, "uv"), 0o755);
  const parentPath = process.env.PATH;
  process.env.PATH = `${bin}:${parentPath ?? ""}`;
  let e: Engine | undefined;
  try {
    e = await Engine.start();
    const base = `http://127.0.0.1:${e.port}`;
    const headers = { authorization: `Bearer ${e.token}`, origin: "http://localhost:1420", "content-type": "application/json" };
    const queued = await fetch(`${base}/settings/voice-models/download`, { method: "POST", headers, body: JSON.stringify({ model: MODEL }) });
    expect(queued.status).toBe(202);
    const state = await waitFor(`${MODEL} to settle`, async () => {
      const r = await fetch(`${base}/settings/voice-models`, { headers });
      const view = (await r.json()) as { states: Record<string, { state: string; detail?: string }> };
      const s = view.states[MODEL];
      return s !== undefined && s.state === "failed" ? s : undefined;
    }, 20_000);
    expect(existsSync(marker)).toBe(false);
    expect(state.detail).toBe("uv is not installed (brew install uv)");
  } finally {
    process.env.PATH = parentPath;
    await e?.stop();
    rmSync(bin, { recursive: true, force: true });
  }
}, T);
