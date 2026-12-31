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

const GRAPHITE_FILL = { dots: [{ h: 255, s: 0 }], intensity: 0.8, grain: 0.2 };
const GRAPHITE = {
  same: true,
  fills: { windows: GRAPHITE_FILL, palette: GRAPHITE_FILL, pill: GRAPHITE_FILL, cards: GRAPHITE_FILL },
  panel: { kind: null, depth: 0.5, dot: { h: 255, s: 0 } },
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
  expect(read["empty file"]).toEqual({ settings: { ...(read["no file"].settings as object), tasks: { mode: "manual" } }, loadError: "settings.json is not valid JSON" });
  expect(read["empty object"]).toEqual({ settings: read["no file"].settings, loadError: null });
});

test("a complete file from an older install is kept, its voices in today's shape, without the old Remember row", () => {
  const { remember, ...proactivity } = OLDER_INSTALL.proactivity;
  expect(remember).toBe("armed");
  expect(read["older install"]).toStrictEqual({
    settings: {
      ...OLDER_INSTALL,
      proactivity,
      appearance: { ...OLDER_INSTALL.appearance, color: GRAPHITE },
      memory: { facts: null, summaries: null, since: null },
      tasks: { mode: "auto" },
      voice: { ...OLDER_INSTALL.voice, speed: "normal", tts: { default: "macos-say", languages: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } } },
    },
    loadError: null,
  });
});

test("a chosen window colour is stored by a PUT and read back after a restart; a bad one is refused and changes nothing", async () => {
  const i = new Installation({ settings: OLDER_INSTALL });
  try {
    const fill = { dots: [{ h: 30, s: 0.7 }, { h: 200, s: 0.4 }], intensity: 0.6, grain: 0.1 };
    const color = { ...GRAPHITE, same: false, fills: { ...GRAPHITE.fills, palette: fill }, panel: { kind: "solid", depth: 0.9, dot: { h: 30, s: 0.7 } } };
    const chosen = { ...OLDER_INSTALL, appearance: { ...OLDER_INSTALL.appearance, color } };
    const d = await i.start();
    expect((await d.api("PUT", "/settings", chosen)).status).toBe(200);
    const bad = { ...chosen, appearance: { ...chosen.appearance, color: { ...color, fills: { ...color.fills, pill: { ...fill, dots: [] } } } } };
    expect((await d.api("PUT", "/settings", bad)).status).toBe(400);
    await i.stop();
    const after = await readBack(i);
    expect(after.loadError).toBeNull();
    expect((after.settings as { appearance: unknown }).appearance).toEqual(chosen.appearance);
  } finally {
    await i.dispose();
  }
}, 60_000);

test("an unreadable choice of model leaves no model running, also after another setting is saved and Engine restarts", async () => {
  const i = new Installation({ settings: { ...OLDER_INSTALL, models: { brain: 5 } } });
  type View = { settings: object; status: { running: { brain: { ref: string | null; error: string | null } } } };
  try {
    const d = await i.start();
    const first = (await d.api<View>("GET", "/settings")).body;
    expect(first.status.running.brain.ref).toBeNull();
    expect(first.status.running.brain.error).toContain("Choose a model again");
    expect((await d.api("PUT", "/settings", { ...first.settings, usage: "keyboard" })).status).toBe(200);
    await i.stop();
    const again = (await (await i.start()).api<View>("GET", "/settings")).body;
    expect(again.settings).toMatchObject({ usage: "keyboard", appearance: { theme: "dark" } });
    expect(again.status.running.brain.ref).toBeNull();
  } finally {
    await i.dispose();
  }
}, 60_000);
