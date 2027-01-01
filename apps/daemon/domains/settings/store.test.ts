import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsStore, SETTINGS_FILENAME } from "./store.js";
import { DEFAULT_ROLE_MODELS } from "../models/index.js";
import { defaultSettings } from "./schema.js";

const dirs: string[] = [];
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), "settings-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("no file: defaults, no error, nothing written", () => {
  const d = dir();
  const s = new SettingsStore(d);
  expect(s.get()).toEqual(defaultSettings());
  expect(s.loadError).toBeNull();
  expect(existsSync(join(d, SETTINGS_FILENAME))).toBe(false);
});

test("save writes a 0600 file that a new store reads back", () => {
  const d = dir();
  const s = new SettingsStore(d);
  const r = s.save({ ...defaultSettings(), voice: { ...defaultSettings().voice, replyLanguage: "en" } });
  expect(r.ok).toBe(true);
  const path = join(d, SETTINGS_FILENAME);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(new SettingsStore(d).get().voice.replyLanguage).toBe("en");
  expect(existsSync(`${path}.tmp`)).toBe(false);
});

test("invalid save is refused: nothing written, state unchanged, no event", () => {
  const d = dir();
  const s = new SettingsStore(d);
  let events = 0;
  s.subscribe(() => events++);
  const r = s.save({ models: { brain: "nonsense" } });
  expect(r.ok).toBe(false);
  expect(existsSync(join(d, SETTINGS_FILENAME))).toBe(false);
  expect(s.get()).toEqual(defaultSettings());
  expect(events).toBe(0);
});

test("a broken file yields defaults + loadError and is left untouched until a save", () => {
  const d = dir();
  const path = join(d, SETTINGS_FILENAME);
  writeFileSync(path, "{ not json");
  const s = new SettingsStore(d);
  expect(s.get()).toEqual({ ...defaultSettings(), tasks: { mode: "manual" } });
  expect(s.loadError).toContain("not valid JSON");
  expect(readFileSync(path, "utf8")).toBe("{ not json");

  writeFileSync(path, JSON.stringify({ models: { brain: "openai-compat:x@nowhere" } }));
  const s2 = new SettingsStore(d);
  expect(s2.loadError).toContain("is invalid");
  expect(s2.get().tasks.mode).toBe("manual");
});

test("subscribers get next and prev on save; a throwing listener does not break the save", () => {
  const s = new SettingsStore(dir());
  const seen: string[] = [];
  s.subscribe(() => {
    throw new Error("boom");
  });
  const off = s.subscribe((next, prev) => seen.push(`${prev.voice.replyLanguage}->${next.voice.replyLanguage}`));
  expect(s.save({ voice: { replyLanguage: "uk" } }).ok).toBe(true);
  off();
  expect(s.save({ voice: { replyLanguage: "ru" } }).ok).toBe(true);
  expect(seen).toEqual(["auto->uk"]);
});

test("a file from before the switches: Remember set to Never means facts are off, any other value is no answer, and an answer wins", () => {
  const read = (file: object): unknown => {
    const d = dir();
    writeFileSync(join(d, SETTINGS_FILENAME), JSON.stringify(file));
    const s = new SettingsStore(d);
    expect(s.loadError).toBeNull();
    expect(s.save(s.get()).ok).toBe(true);
    expect(readFileSync(join(d, SETTINGS_FILENAME), "utf8")).not.toContain("remember");
    return new SettingsStore(d).get().memory;
  };
  expect(read({ proactivity: { remember: "never" } })).toStrictEqual({ facts: "off", summaries: null, since: null });
  expect(read({ proactivity: { remember: "armed" } })).toStrictEqual({ facts: null, summaries: null, since: null });
  expect(read({ proactivity: { remember: "never" }, memory: { facts: "on" } })).toStrictEqual({ facts: "on", summaries: null, since: null });
});

test("the two memory switches start unanswered, and saving one never changes the other", () => {
  const s = new SettingsStore(dir(), () => 100);
  expect(s.get().memory).toEqual({ facts: null, summaries: null, since: null });
  expect(s.save({ ...s.get(), memory: { ...s.get().memory, facts: "on" } }).ok).toBe(true);
  expect(s.get().memory).toEqual({ facts: "on", summaries: null, since: null });
  expect(s.save({ ...s.get(), memory: { ...s.get().memory, summaries: "off" } }).ok).toBe(true);
  expect(s.get().memory).toEqual({ facts: "on", summaries: "off", since: null });
});

test("memory.since is the time summaries were last turned on, whatever the client sends", () => {
  let now = 100;
  const s = new SettingsStore(dir(), () => now);
  const set = (memory: object): number | null => {
    expect(s.save({ ...s.get(), memory: { ...s.get().memory, ...memory } }).ok).toBe(true);
    return s.get().memory.since;
  };
  expect(set({ facts: "on", since: 7 })).toBeNull();
  expect(set({ summaries: "on", since: 7 })).toBe(100);
  now = 200;
  expect(set({ facts: "off", since: null })).toBe(100);
  expect(set({ summaries: "off" })).toBe(100);
  expect(set({ summaries: "on" })).toBe(200);
});

test("get() returns a copy: mutating it does not change the store", () => {
  const s = new SettingsStore(dir());
  const g = s.get();
  g.voice.replyLanguage = "ru";
  expect(s.get().voice.replyLanguage).toBe("auto");
});

test("a stale temp file with loose permissions does not leak its mode into settings.json", () => {
  const d = dir();
  const path = join(d, SETTINGS_FILENAME);
  writeFileSync(`${path}.tmp`, "old", { mode: 0o644 });
  expect(new SettingsStore(d).save({}).ok).toBe(true);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("the file the store writes is the fixture the Tauri shell's hotkeys test reads (usage + hotkeys, a bare PageUp)", () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-usage-"));
  try {
    const store = new SettingsStore(dir);
    expect(store.save({ hotkeys: { palette: "Alt+K", voice: "PageUp" }, usage: "voice", voice: { enabled: true } }).ok).toBe(true);
    const written = readFileSync(join(dir, SETTINGS_FILENAME), "utf8");
    const fixture = readFileSync(join(import.meta.dir, "../../../../apps/overlay/src-tauri/fixtures/settings-daemon-written.json"), "utf8");
    expect(written).toBe(fixture);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const HAIKU = "anthropic:claude-haiku-5-5";
const GROK = "xai:grok-4";
const withPaused = (ref: string, models: { brain?: string | null; memory?: string | null }) => ({ ...defaultSettings(), models: { ...defaultSettings().models, ...models }, myModels: [{ ref, name: "M", paused: true }] });

test("a paused model can't be the one that answers or remembers, also when it is the built-in choice", () => {
  const d = dir();
  const s = new SettingsStore(d);
  const sonnet = `${DEFAULT_ROLE_MODELS.brain.provider}:${DEFAULT_ROLE_MODELS.brain.model}`;
  for (const wrong of [withPaused(HAIKU, { brain: HAIKU }), withPaused(HAIKU, { memory: HAIKU }), withPaused(sonnet, {})]) {
    const r = s.save(wrong);
    expect(!r.ok && r.issues[0]).toContain("is paused");
  }
  expect(existsSync(join(d, SETTINGS_FILENAME))).toBe(false);
  expect(s.save(withPaused(HAIKU, { brain: GROK })).ok).toBe(true);
  expect(new SettingsStore(d).get().myModels).toStrictEqual([{ ref: HAIKU, name: "M", paused: true }]);
});

test("a file that pauses the model it answers with still loads and saves: that model is not paused", () => {
  const d = dir();
  writeFileSync(join(d, SETTINGS_FILENAME), JSON.stringify(withPaused(HAIKU, { brain: HAIKU })));
  const s = new SettingsStore(d);
  expect([s.loadError, s.get().myModels]).toEqual([null, [{ ref: HAIKU, name: "M" }]]);
  expect(s.save(s.get()).ok).toBe(true);
});
