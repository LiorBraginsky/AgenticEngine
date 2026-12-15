/**
 * Temporary snapshot (b) of the safety net: what the daemon makes of a settings.json, as the
 * settings screen reads it back (GET /settings: the parsed settings and the load error), for an
 * empty file, an empty object and one realistic file from an older install (the old per-language
 * voice shape, two endpoints, a custom pill position).
 *
 * Recorded in snapshots-temp/settings-parsed.json; deleted at the end of the restructure.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { expectSnapshot, Installation } from "./harness.js";

const REALISTIC = {
  version: 1,
  agent: "default",
  models: { brain: "openai-compat:qwen3:8b@ollama", fast: null, memory: "anthropic:claude-haiku-5-5" },
  endpoints: {
    ollama: { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
    "deep-seek": { baseUrl: "https://api.deepseek.com/v1", profile: "generic" },
  },
  voice: { enabled: true, stt: "parakeet-tdt-0.6b-v3-uk", tts: { uk: "holos-uk", en: "kokoro-en" }, replyLanguage: "uk" },
  presence: { mode: "orb", character: "ember" },
  appearance: { theme: "dark", pill: { position: "custom", custom: { x: 0.8, y: 0.1 }, style: "captions" } },
  hotkeys: { palette: "CommandOrControl+Shift+Space", voice: "PageUp" },
  usage: "voice",
  claudeCode: { folder: null },
  proactivity: {
    remember: "armed",
    prepare: "once",
    speakFirst: "armed",
    quietHours: { start: "22:00", end: "07:30" },
    privatePlace: true,
    mutedUntil: null,
    silenced: [{ key: "ritual:evening", label: "Evening review", why: "never" }],
  },
};

const FILES: Record<string, string> = {
  "empty file": "",
  "empty object": "{}",
  "realistic file": JSON.stringify(REALISTIC, null, 2),
};

let inst: Installation | undefined;
afterAll(async () => {
  await inst?.dispose();
});

const parsed: Record<string, { settings: unknown; loadError: string | null }> = {};

beforeAll(async () => {
  const i = new Installation();
  inst = i;
  for (const [name, content] of Object.entries(FILES)) {
    i.writeData("settings.json", content);
    const d = await i.start();
    const view = await d.api<{ settings: unknown; status: { loadError: string | null } }>("GET", "/settings");
    parsed[name] = { settings: view.body.settings, loadError: view.body.status.loadError };
    await i.stop();
  }
}, 30_000);

test("snapshot: the settings schema's parse of an empty file, an empty object and a realistic file", () => {
  expect(Object.keys(parsed)).toEqual(Object.keys(FILES));
  expectSnapshot("settings-parsed", parsed);
});
