import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, SettingsStore, VoiceModelLibrary } from "../domains/settings/index.js";
import { startDaemon } from "./index.js";
import { seedTestToken } from "./test-token.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(what: string, cond: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !cond(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

test("only chosen models download: another choice stops the download of the one before it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "voice-choice-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const before = process.env["AGENTIC_DATA_DIR"];
  process.env["AGENTIC_DATA_DIR"] = dataDir;
  cleanups.push(() => {
    if (before === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = before;
  });
  seedTestToken(dataDir);
  const settings = new SettingsStore(dataDir);
  const start = defaultSettings();
  start.voice.mode = "manual";
  start.voice.tts.languages = { en: "macos-say" };
  expect(settings.save(start).ok).toBe(true);

  const running: string[] = [];
  const voiceModels = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: join(dataDir, "hf") },
    downloader: {
      download: ({ repo }, signal) => {
        running.push(repo);
        return new Promise((_, reject) => signal?.addEventListener("abort", () => { running.splice(running.indexOf(repo), 1); reject(new Error("stopped")); }, { once: true }));
      },
    },
  });
  const server = startDaemon(0, undefined, undefined, null, { keyStatus: () => "missing", voiceModels, settings });
  cleanups.push(() => server.stop(true));

  const speakWith = (en: string): void => {
    const next = structuredClone(settings.get());
    next.voice.tts.languages.en = en;
    expect(settings.save(next).ok).toBe(true);
  };
  speakWith("kokoro-en");
  await until("the first choice to download", () => running.includes("mlx-community/Kokoro-82M-bf16"));
  speakWith("zonos3-mini");
  expect(voiceModels.state("kokoro-en").state).toBe("missing");
  expect(["queued", "downloading"]).toContain(voiceModels.state("zonos3-mini").state);
  await until("the first download to end", () => !running.includes("mlx-community/Kokoro-82M-bf16"));

  const easy = structuredClone(settings.get());
  easy.voice.mode = "easy";
  settings.save(easy);
  voiceModels.request("whisper-large-v3-turbo");
  settings.save({ ...easy, voice: { ...easy.voice, mode: "manual" } });
  const ears = structuredClone(settings.get());
  ears.voice.stt = "parakeet-tdt-0.6b-v3";
  ears.voice.listen = {};
  settings.save(ears);
  expect(voiceModels.state("whisper-large-v3-turbo").state).toBe("missing");
  settings.save({ ...ears, voice: { ...ears.voice, mode: "easy" } });
  expect(["queued", "downloading"]).toContain(voiceModels.state("whisper-large-v3-turbo").state);
});
