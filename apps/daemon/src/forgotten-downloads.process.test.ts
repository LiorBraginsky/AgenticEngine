import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VOICE_MODELS } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { defaultSettings, voiceModelsNeeded } from "../domains/settings/index.js";

let home: string;
let parts: string[];
const left = (): string[] => parts.filter((part) => existsSync(part));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "forgotten-downloads-"));
  const needed = voiceModelsNeeded(defaultSettings());
  const spare = VOICE_MODELS.find((m) => m.source && !needed.includes(m.id))!.source!;
  const repo = join(home, "hf", `models--${spare.repo.replaceAll("/", "--")}`);
  parts = [join(home, "data", "models", "engine", "some.gguf.part"), join(repo, "blobs", "abc.incomplete")];
  const long = new Date(Date.now() - 60 * 60 * 1000);
  for (const part of parts) {
    mkdirSync(dirname(part), { recursive: true });
    writeFileSync(part, "x");
    utimesSync(part, long, long);
  }
  writeFileSync(join(repo, ".engine-unfinished"), "");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function start(port: number): Promise<boolean> {
  const env = daemonEnv({ home, dataDir: join(home, "data"), port }, { HF_HUB_CACHE: join(home, "hf") });
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "index.ts")], { env, stdout: "pipe", stderr: "ignore" });
  try {
    let out = "";
    const text = new TextDecoder();
    for await (const chunk of proc.stdout) {
      out += text.decode(chunk, { stream: true });
      if (out.includes("[daemon] listening on")) return true;
    }
    return false;
  } finally {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

test("the daemon drops parts of downloads that were cut off before it started", async () => {
  expect(await start(0)).toBe(true);
  expect(left()).toEqual([]);
}, 30_000);

test("a daemon that finds its port taken by another one deletes nothing", async () => {
  using other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  expect(await start(other.port!)).toBe(false);
  expect(left()).toEqual(parts);
}, 30_000);
