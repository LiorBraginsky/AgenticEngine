import { expect, test } from "bun:test";
import { VOICE_MODELS } from "@agentic/contracts";
import type { SettingsApiDeps } from "../settings/api.js";
import type { ModelState } from "../settings/types.js";
import { sampleView } from "../settings/fixtures.test-util.js";
import { downloadMb, downloadWords } from "./voice-missing.js";

const EAR = "whisper-large-v3-turbo";
const MB = 1_000_000;

function words(states: Record<string, ModelState>, status: Record<string, number> = {}, canDownload = true): { said: Promise<string | undefined>; mb: Promise<number>; asked: string[] } {
  const settings = sampleView();
  settings.settings.voice = { enabled: true, stt: EAR, tts: { default: "macos-say", languages: {} }, replyLanguage: "auto", mode: "manual" };
  const models = {
    canDownload,
    inUse: [],
    models: VOICE_MODELS.map((m) => ({ ...m, sizeMb: m.id === EAR ? 1600 : m.sizeMb })),
    helpers: [{ id: "silero-vad", label: "Silero VAD", sizeMb: 2, license: "MIT" }],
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
  return { said, mb: said.then(() => downloadMb(api)), asked };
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
  expect(await words({}).mb).toBe(1600);
  expect(await words({ [EAR]: { state: "failed", detail: "no space" } as ModelState, "silero-vad": { state: "missing", bytes: 0 } }).mb).toBe(1602);
  expect(await words({ [EAR]: { state: "downloading", bytes: 1000 * MB } }).mb).toBe(600);
  expect(await words({ [EAR]: { state: "installed", bytes: 1600 * MB } }).mb).toBe(0);
  expect(await words({}, {}, false).mb).toBe(0);
  expect(await words({}, { "/settings": 500 }).mb).toBe(0);
});
