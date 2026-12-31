import { expect, test } from "bun:test";
import { VOICE_LIBRARIES, VOICE_MODELS } from "@agentic/contracts";
import type { SettingsApiDeps } from "../settings/api.js";
import type { ModelState } from "../settings/types.js";
import { sampleView } from "../settings/fixtures.test-util.js";
import type { DownloadSize } from "./voice-off.js";
import { downloadSize, downloadWords } from "./voice-missing.js";

const EAR = "whisper-large-v3-turbo";
const MB = 1_000_000;

function words(states: Record<string, ModelState>, status: Record<string, number> = {}, canDownload = true): { said: Promise<string | undefined>; size: Promise<DownloadSize>; asked: string[] } {
  const settings = sampleView();
  settings.settings.voice = { enabled: true, stt: EAR, tts: { default: "macos-say", languages: {} }, replyLanguage: "auto", mode: "manual" };
  const models = {
    canDownload,
    inUse: [],
    models: VOICE_MODELS.map((m) => ({ ...m, sizeMb: m.id === EAR ? 1600 : m.sizeMb })),
    helpers: [{ id: "silero-vad", label: "Silero VAD", sizeMb: 2, license: "MIT" }, ...(VOICE_LIBRARIES.id in states ? [{ id: VOICE_LIBRARIES.id, label: "Libraries", sizeMb: 450, license: "MIT" }] : [])],
    states: { ...Object.fromEntries(VOICE_MODELS.map((m) => [m.id, m.source ? { state: "missing", bytes: 0 } : { state: "builtin" }])), "silero-vad": { state: "installed", bytes: 2 * MB }, ...states },
  };
  const answers: Record<string, object> = { "/settings": settings, "/settings/voice-models": models };
  const asked: string[] = [];
  const api: SettingsApiDeps = {
    baseUrl: "http://engine",
    token: "t",
    fetchFn: (u, init) => {
      const { pathname } = new URL(u);
      asked.push(`${init?.method ?? "GET"} ${pathname}`);
      return Promise.resolve(new Response(JSON.stringify(answers[pathname]), { status: status[pathname] ?? 200 }));
    },
  };
  const said = downloadWords(api);
  return { said, size: said.then(() => downloadSize(api)), asked };
}

test("while the chosen models download, the words say how much is here; both places are only read, once", async () => {
  const { said, asked } = words({ [EAR]: { state: "downloading", bytes: 1000 * MB } });
  expect(await said).toBe("My voice is still downloading: 1.0 of 1.6 GB.");
  expect(asked.slice(0, 2).sort()).toEqual(["GET /settings", "GET /settings/voice-models"]);
});

test("nothing is on its way, or only a model nobody chose is: no words about a download", async () => {
  expect(await words({}).said).toBeUndefined();
  expect(await words({ [EAR]: { state: "failed", detail: "no space" } as ModelState }).said).toBeUndefined();
  expect(await words({ "parakeet-tdt-0.6b-v3": { state: "downloading", bytes: MB } }).said).toBeUndefined();
});

test("the engine does not answer one of the two: no words", async () => {
  const going = { [EAR]: { state: "downloading", bytes: MB } } as const;
  expect(await words(going, { "/settings": 500 }).said).toBeUndefined();
  expect(await words(going, { "/settings/voice-models": 500 }).said).toBeUndefined();
});

test("what turning voice on would still download: all that is missing or failed, the rest of what is on its way, nothing when it is here or cannot be had", async () => {
  expect(await words({}).size).toEqual({ mb: 1600, checking: false });
  expect(await words({ [EAR]: { state: "failed", detail: "no space" } as ModelState, "silero-vad": { state: "missing", bytes: 0 } }).size).toEqual({ mb: 1602, checking: false });
  expect(await words({ [EAR]: { state: "downloading", bytes: 1000 * MB } }).size).toEqual({ mb: 600, checking: false });
  expect(await words({ [EAR]: { state: "installed", bytes: 1600 * MB } }).size).toEqual({ mb: 0, checking: false });
  expect(await words({}, {}, false).size).toEqual({ mb: 0, checking: false });
  expect(await words({}, { "/settings": 500 }).size).toEqual({ mb: 0, checking: false });
});

test("the libraries are not checked yet: the size says it may still grow, then counts them once they turn out to be missing", async () => {
  const here = { [EAR]: { state: "installed", bytes: 1600 * MB } } as const;
  expect(await words({ [VOICE_LIBRARIES.id]: { state: "queued", bytes: 0 } }).size).toEqual({ mb: 1600, checking: true });
  expect(await words({ ...here, [VOICE_LIBRARIES.id]: { state: "queued", bytes: 0 } }).size).toEqual({ mb: 0, checking: true });
  expect(await words({ [VOICE_LIBRARIES.id]: { state: "missing", bytes: 0 } }).size).toEqual({ mb: 2050, checking: false });
  expect(await words({ ...here, [VOICE_LIBRARIES.id]: { state: "missing", bytes: 0 } }).size).toEqual({ mb: 450, checking: false });
});
