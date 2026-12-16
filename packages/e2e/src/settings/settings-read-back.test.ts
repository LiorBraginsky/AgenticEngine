/**
 * What the real daemon (its own process, as the app starts it) makes of a settings.json, as the
 * settings screen reads it back (GET /settings: the parsed settings and the load error).
 *
 * An empty file is not JSON: the defaults, with a load error. An empty object is valid: the
 * defaults, no error. A complete file from an older install (the old per-language voice shape
 * without Russian, two endpoints, a dragged pill, a silenced reminder) is kept as it was written,
 * its voices in today's shape with the default voice for the language it did not name.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation } from "../safety-net/harness.js";

const OLDER_INSTALL = {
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

type Read = { settings: unknown; loadError: string | null };

let inst: Installation | undefined;
type Case = "no file" | "empty file" | "empty object" | "older install";
const read = {} as Record<Case, Read>;

async function readBack(i: Installation): Promise<Read> {
  const d = await i.start();
  try {
    const view = await d.api<{ settings: unknown; status: { loadError: string | null } }>("GET", "/settings");
    if (view.status !== 200) throw new Error(`GET /settings answered ${view.status}`);
    return { settings: view.body.settings, loadError: view.body.status.loadError };
  } finally {
    await i.stop();
  }
}

beforeAll(async () => {
  const i = new Installation();
  inst = i;
  read["no file"] = await readBack(i);
  i.writeData("settings.json", "");
  read["empty file"] = await readBack(i);
  i.writeData("settings.json", "{}");
  read["empty object"] = await readBack(i);
  i.writeData("settings.json", JSON.stringify(OLDER_INSTALL, null, 2));
  read["older install"] = await readBack(i);
}, 60_000);

afterAll(async () => {
  await inst?.dispose();
});

test("an empty file reads as the defaults with a load error; an empty object as the defaults", () => {
  expect(read["no file"].loadError).toBeNull();
  expect(read["empty file"]).toEqual({ settings: read["no file"].settings, loadError: "settings.json is not valid JSON" });
  expect(read["empty object"]).toEqual({ settings: read["no file"].settings, loadError: null });
});

test("a complete file from an older install is kept, its voices in today's shape", () => {
  expect(read["older install"]).toEqual({
    settings: {
      ...OLDER_INSTALL,
      voice: { ...OLDER_INSTALL.voice, tts: { default: "macos-say", languages: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } } },
    },
    loadError: null,
  });
});
