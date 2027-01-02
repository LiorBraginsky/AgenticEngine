import { afterAll, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrowser, Engine, waitFor } from "./harness.js";

const MODEL = "kokoro-en";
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
  const spawn = spyOn(Bun, "spawn");
  let e: Engine | undefined;
  try {
    e = await Engine.start();
    const daemonEnvs = spawn.mock.calls.flatMap((call) => {
      const env = (call as unknown as [unknown, { env?: Record<string, string> }?])[1]?.env;
      return env?.AGENTIC_DATA_DIR === undefined ? [] : [env];
    });
    expect(daemonEnvs).toHaveLength(1);
    const daemonPath = (daemonEnvs[0]!.PATH ?? "").split(":");
    expect(daemonPath).not.toContain(bin);
    expect(daemonPath.filter((d) => existsSync(join(d, "uv")))).toEqual([]);
    expect(daemonEnvs[0]).toMatchObject({ UV_OFFLINE: "1", HF_HUB_OFFLINE: "1" });
    const base = `http://127.0.0.1:${e.port}`;
    const headers = { authorization: `Bearer ${e.token}`, origin: "http://localhost:1420", "content-type": "application/json" };
    const queued = await fetch(`${base}/settings/voice-models/download`, { method: "POST", headers, body: JSON.stringify({ model: MODEL }) });
    const modelState = async (): Promise<{ state: string; detail?: string } | undefined> => {
      const r = await fetch(`${base}/settings/voice-models`, { headers });
      return ((await r.json()) as { states: Record<string, { state: string; detail?: string }> }).states[MODEL];
    };
    if (process.platform === "darwin") {
      expect(queued.status).toBe(202);
      const settled = await waitFor(`${MODEL} to settle`, async () => {
        const s = await modelState();
        return s?.state === "failed" ? s : undefined;
      }, 20_000);
      expect(settled.detail).toBe("uv is not installed (brew install uv)");
    } else {
      expect(queued.status).toBe(409);
      expect(((await queued.json()) as { error: string }).error).toBe("downloads_off");
      expect((await modelState())?.state).toBe("missing");
    }
    expect(existsSync(marker)).toBe(false);
  } finally {
    spawn.mockRestore();
    process.env.PATH = parentPath;
    rmSync(bin, { recursive: true, force: true });
    await e?.stop();
  }
}, T);
