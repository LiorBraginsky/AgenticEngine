import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VOICE_MODELS } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { defaultSettings, voiceModelsNeeded } from "../domains/settings/index.js";

test("the daemon drops parts of downloads that were cut off before it started", async () => {
  const home = mkdtempSync(join(tmpdir(), "forgotten-downloads-"));
  const dataDir = join(home, "data");
  const cache = join(home, "hf");
  const needed = voiceModelsNeeded(defaultSettings());
  const spare = VOICE_MODELS.find((m) => m.source && !needed.includes(m.id))!.source!;
  const repo = join(cache, `models--${spare.repo.replaceAll("/", "--")}`);
  const parts = [join(dataDir, "models", "engine", "some.gguf.part"), join(repo, "blobs", "abc.incomplete")];
  const long = new Date(Date.now() - 60 * 60 * 1000);
  for (const part of parts) {
    mkdirSync(dirname(part), { recursive: true });
    writeFileSync(part, "x");
    utimesSync(part, long, long);
  }
  writeFileSync(join(repo, ".engine-unfinished"), "");
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "index.ts")], { env: daemonEnv({ home, dataDir, port: 0 }, { HF_HUB_CACHE: cache }), stdout: "pipe", stderr: "ignore" });
  try {
    let out = "";
    const text = new TextDecoder();
    for await (const chunk of proc.stdout) {
      out += text.decode(chunk, { stream: true });
      if (out.includes("[daemon] listening on")) break;
    }
    expect(out).toContain("[daemon] listening on");
    expect(parts.filter((part) => existsSync(part))).toEqual([]);
  } finally {
    proc.kill("SIGKILL");
    await proc.exited;
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
