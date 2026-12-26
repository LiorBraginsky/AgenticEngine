import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_LIBRARIES, VOICE_PRINTS, type HfSource } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { VoiceModelLibrary } from "../settings/index.js";

const REPO = VOICE_PRINTS.source.repo;

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function daemonWith(voice: "1" | undefined, onDisk = false) {
  const dataDir = mkdtempSync(join(tmpdir(), "voice-prints-"));
  const hub = join(dataDir, "hub");
  const folder = join(hub, `models--${REPO.replace("/", "--")}`, "snapshots", VOICE_PRINTS.source.revision!);
  const arrive = (): void => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "voxceleb_CAM++.onnx"), "x");
  };
  if (onDisk) arrive();
  const asked: string[] = [];
  let prepared = 0;
  const release = Promise.withResolvers<void>();
  const library = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: hub },
    libraries: { ready: () => Promise.resolve(true), prepare: () => (prepared++, Promise.resolve()) },
    downloader: {
      async download(source: HfSource) {
        asked.push(source.repo);
        if (source.repo !== REPO) return;
        await release.promise;
        arrive();
      },
    },
  });
  const saved = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = await import("../../src/index.js");
  const env: Record<string, string | undefined> = { ...process.env, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE: voice };
  delete env["AGENTIC_VOICE_WORKER_CMD"];
  const daemon = startDaemon(0, undefined, undefined, null, { env, keyStatus: () => "missing", voiceModels: library });
  const token = new TokenStore(dataDir).token();
  stops.push(async () => {
    release.resolve();
    await daemon.stop(true);
    if (saved === undefined) delete process.env.AGENTIC_DATA_DIR;
    else process.env.AGENTIC_DATA_DIR = saved;
    rmSync(dataDir, { recursive: true, force: true });
  });
  const call = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`, {
      method: body === undefined ? "GET" : "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: "tauri://localhost" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  };
  return { asked, library, call, folder, release: release.resolve, prepared: () => prepared };
}

async function until(what: string, cond: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

test("with voice on, the daemon fetches the voice print model at start and Settings never shows it", async () => {
  const d = await daemonWith("1");
  await until("the model to be asked for", () => d.asked.length === 1);
  expect(d.asked).toEqual([REPO]);
  const during = await d.call("/settings/voice-models");
  d.release();
  await d.library.settled();
  expect(existsSync(d.folder)).toBe(true);
  expect(d.library.absent([VOICE_PRINTS.id])).toEqual([]);
  for (const view of [during, await d.call("/settings/voice-models")]) {
    expect(JSON.stringify(view)).not.toContain(VOICE_PRINTS.id);
    const states = Object.entries(view["states"] as Record<string, { state: string }>).filter(([id]) => id !== VOICE_LIBRARIES.id);
    expect(new Set(states.map(([, s]) => s.state))).toEqual(new Set(["missing", "builtin"]));
  }
  expect(d.prepared()).toBe(0);
});

test("with voice off nothing is fetched; when it is turned on, this model comes after the ones voice needs", async () => {
  const d = await daemonWith(undefined);
  const view = (await d.call("/settings")) as { settings: { voice: Record<string, unknown> } };
  expect(d.asked).toEqual([]);
  await d.call("/settings", { ...view.settings, voice: { ...view.settings.voice, enabled: true } });
  await until("the model to be asked for", () => d.asked.includes(REPO));
  expect(d.asked).toHaveLength(5);
  expect(d.asked.at(-1)).toBe(REPO);
});

test("a model that is already here is not asked for again", async () => {
  const d = await daemonWith("1", true);
  await d.call("/settings");
  await d.library.settled();
  expect(d.asked).toEqual([]);
});
