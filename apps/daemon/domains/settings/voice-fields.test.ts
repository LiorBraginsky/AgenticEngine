import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, parseSettings } from "./schema.js";
import { SettingsStore } from "./store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "voice-fields-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const GOOD = {
  mode: "cloud",
  listen: { uk: "parakeet-tdt-0.6b-v3-uk", pl: "parakeet-tdt-0.6b-v3" },
  cloud: {
    services: ["some-service", "custom"],
    hear: { service: "some-service" },
    speak: { service: "custom", voice: "v1", name: "Anna", model: "m1" },
    localLanguages: ["uk", "pl"],
    custom: { baseUrl: "https://speech.example/v1", hearModel: "h", speakModel: "s", voice: "v1" },
  },
};

const withVoice = (more: Record<string, unknown>) => {
  const s = defaultSettings();
  return { ...s, voice: { ...s.voice, ...more } };
};

function load(file: unknown): SettingsStore {
  writeFileSync(join(dir, "settings.json"), JSON.stringify(file));
  return new SettingsStore(dir);
}

test("a file from before the modes reads as it is and saves without any new field", () => {
  const old = defaultSettings();
  old.voice.replyLanguage = "uk";
  const store = load(old);
  expect(store.loadError).toBeNull();
  expect(store.get()).toEqual(old);
  store.save(store.get());
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual(old);
});

test("mode, listening per language and cloud choices are saved and read back, with a service this build does not know", () => {
  const store = new SettingsStore(dir);
  expect(store.save(withVoice(GOOD)).ok).toBe(true);
  expect(new SettingsStore(dir).get().voice).toMatchObject(GOOD);
});

test.each([
  ["mode", { mode: "auto" }],
  ["listen: a model that does not hear the language", { listen: { ja: "parakeet-tdt-0.6b-v3" } }],
  ["listen: a voice, not a listening model", { listen: { en: "kokoro-en" } }],
  ["listen: an unknown language", { listen: { xx: "whisper-large-v3-turbo" } }],
  ["speakers: a model without voices", { speakers: { "macos-say": "anna" } }],
  ["a service id that is not an id", { cloud: { services: ["../x"] } }],
  ["an unknown language kept on this Mac", { cloud: { services: [], localLanguages: ["xx"] } }],
  ["plain http away from this Mac", { cloud: { services: ["custom"], custom: { baseUrl: "http://speech.example" } } }],
  ["a key inside the address", { cloud: { services: ["custom"], custom: { baseUrl: "https://u:p@speech.example" } } }],
  ["too many services", { cloud: { services: Array.from({ length: 17 }, (_, i) => `s${i}`) } }],
])("refused on save: %s", (_name, more) => {
  expect(parseSettings(withVoice(more)).ok).toBe(false);
});

test("on load a wrong new value is dropped alone; everything else in the file stays", () => {
  const store = load({
    ...withVoice({
      replyLanguage: "uk",
      mode: "someday",
      listen: { uk: "parakeet-tdt-0.6b-v3-uk", pl: "gone-model" },
      speakers: { "kokoro-en": "anna" },
      cloud: { services: ["Bad Id", "some-service", 3], hear: { service: 7 }, speak: { service: "some-service", voice: "v", name: "V" }, localLanguages: ["uk", "xx", 3] },
    }),
    usage: "voice",
  });
  expect(store.loadError).toBeNull();
  const { voice, usage } = store.get();
  expect(usage).toBe("voice");
  expect(voice).toEqual({
    ...defaultSettings().voice,
    replyLanguage: "uk",
    listen: { uk: "parakeet-tdt-0.6b-v3-uk" },
    speakers: {},
    cloud: { services: ["some-service"], speak: { service: "some-service", voice: "v", name: "V" }, localLanguages: ["uk"] },
  });
});

test("on load a new field of a wrong shape is dropped whole", () => {
  const store = load(withVoice({ mode: 1, listen: [], speakers: "x", cloud: null }));
  expect(store.loadError).toBeNull();
  expect(store.get()).toEqual(defaultSettings());
});
