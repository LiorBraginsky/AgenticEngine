import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHOOSE_MODEL_AGAIN, roleTarget } from "../models/index.js";
import { applySettingsUnderEnv, relayerSettings } from "./env-layer.js";
import { defaultSettings } from "./schema.js";
import { SETTINGS_FILENAME, SettingsStore } from "./store.js";

const LOCAL = "openai-compat:qwen3:8b@ollama";
const dirs: string[] = [];

function folder(file: unknown): { dir: string; path: string; bad: string; text: string } {
  const dir = mkdtempSync(join(tmpdir(), "settings-damaged-"));
  dirs.push(dir);
  const path = join(dir, SETTINGS_FILENAME);
  const text = typeof file === "string" ? file : JSON.stringify(file);
  writeFileSync(path, text);
  return { dir, path, bad: `${path}.bad`, text };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const brainOf = (s: SettingsStore) => {
  const env: Record<string, string | undefined> = {};
  applySettingsUnderEnv(s.get(), env, s.modelsUnread());
  return roleTarget("brain", env);
};

test("one unknown value costs only its own section: the model, the rules for tasks and the rest stay", () => {
  const f = folder({ models: { brain: LOCAL, fast: LOCAL, memory: null }, voice: { stt: "from-another-version" }, tasks: { mode: "bypass" }, usage: "keyboard", memory: { facts: "off" } });
  const s = new SettingsStore(f.dir);
  expect(s.loadError).toContain("voice.stt");
  expect(s.get()).toMatchObject({ models: { brain: LOCAL }, tasks: { mode: "bypass" }, usage: "keyboard", memory: { facts: "off" }, voice: defaultSettings().voice });
  expect(s.modelsUnread()).toBe(false);
  expect(brainOf(s).ref).toMatchObject({ provider: "openai-compat", model: "qwen3:8b" });
});

test("a file of another version keeps every section this version can read", () => {
  const s = new SettingsStore(folder({ version: 7, models: { brain: LOCAL }, usage: "voice" }).dir);
  expect(s.loadError).toContain("version");
  expect(s.get()).toMatchObject({ version: 1, models: { brain: LOCAL }, usage: "voice", tasks: { mode: "manual" } });
});

test("sections that only fail together lose only the one at fault", () => {
  const same = defaultSettings().hotkeys.palette;
  const s = new SettingsStore(folder({ usage: "nonsense", hotkeys: { palette: same, voice: same }, appearance: { theme: "dark" } }).dir);
  expect(s.get()).toMatchObject({ usage: "both", hotkeys: defaultSettings().hotkeys, appearance: { theme: "dark" } });
});

const NO_MODEL: [string, unknown][] = [
  ["not JSON", "{ not json"],
  ["not an object", "[]"],
  ["a model that is no reference", { models: { brain: "nonsense" } }],
];

for (const [name, file] of NO_MODEL) {
  test(`${name}: no model answers, and a save of something else does not pick one, not even after a restart`, () => {
    const f = folder(file);
    const s = new SettingsStore(f.dir);
    expect(s.modelsUnread()).toBe(true);
    expect(brainOf(s)).toMatchObject({ secret: null, configError: CHOOSE_MODEL_AGAIN });
    expect(s.save({ ...s.get(), usage: "voice" }).ok).toBe(true);
    expect(brainOf(s).configError).toBe(CHOOSE_MODEL_AGAIN);
    const again = new SettingsStore(f.dir);
    expect(again.get().usage).toBe("voice");
    expect(brainOf(again).configError).toBe(CHOOSE_MODEL_AGAIN);
    expect(again.save({ ...again.get(), models: { brain: LOCAL, fast: LOCAL, memory: null } }).ok).toBe(true);
    expect(readFileSync(f.bad, "utf8")).toBe(f.text);
    const healed = new SettingsStore(f.dir);
    expect([healed.loadError, healed.modelsUnread(), healed.get().models.brain]).toStrictEqual([null, false, LOCAL]);
  });
}

test("a model whose server settings cannot be read is not swapped for the default server or model", () => {
  const router = "openai-compat:maker/a@router";
  const s = new SettingsStore(folder({ models: { brain: router }, endpoints: { router: { baseUrl: "ftp://x", profile: "generic" } } }).dir);
  expect(brainOf(s)).toMatchObject({ secret: null, configError: CHOOSE_MODEL_AGAIN });
});

test("choosing a model again puts it to work without a restart", () => {
  const s = new SettingsStore(folder("{ not json").dir);
  const env: Record<string, string | undefined> = {};
  applySettingsUnderEnv(s.get(), env, s.modelsUnread());
  s.subscribe((next, prev) => void relayerSettings(next, prev, {}, env, s.modelsUnread()));
  s.save({ ...s.get(), usage: "voice" });
  expect(roleTarget("brain", env).configError).toBe(CHOOSE_MODEL_AGAIN);
  s.save({ ...s.get(), models: { brain: LOCAL, fast: null, memory: null } });
  expect(roleTarget("brain", env)).toMatchObject({ ref: { model: "qwen3:8b" } });
  expect(env["AGENTIC_MODEL_FAST"]).toBeUndefined();
});

test("the damaged file is copied beside before the first save, for this person only; a healthy file never is", () => {
  const f = folder({ usage: "nonsense", models: { brain: LOCAL } });
  const s = new SettingsStore(f.dir);
  expect(existsSync(f.bad)).toBe(false);
  s.save({ ...s.get(), usage: "voice" });
  s.save({ ...s.get(), usage: "both" });
  expect(readFileSync(f.bad, "utf8")).toBe(f.text);
  expect(statSync(f.bad).mode & 0o777).toBe(0o600);
  const healthy = folder({ usage: "voice" });
  const h = new SettingsStore(healthy.dir);
  h.save(h.get());
  expect(existsSync(healthy.bad)).toBe(false);
});

test("a later damage of the models alone is copied too, though an older copy is there", () => {
  const f = folder({ usage: "nonsense", models: { brain: LOCAL } });
  const s = new SettingsStore(f.dir);
  s.save({ ...s.get(), usage: "voice" });
  const later = JSON.stringify({ models: { brain: "my-old-choice" }, usage: "voice" });
  writeFileSync(f.path, later);
  const again = new SettingsStore(f.dir);
  again.save({ ...again.get(), models: { brain: LOCAL, fast: null, memory: null } });
  expect(readFileSync(f.bad, "utf8")).toBe(later);
});

for (const [name, file] of [...NO_MODEL, ["a model that is no reference, beside a good one for memory", { models: { brain: "nonsense", memory: "openai-compat:old@ollama" } }] as [string, unknown]]) {
  test(`${name}: a model picked only for memory stays after a restart, and none is picked for answers`, () => {
    const f = folder(file);
    const s = new SettingsStore(f.dir);
    s.save({ ...s.get(), models: { brain: null, fast: null, memory: LOCAL } });
    const again = new SettingsStore(f.dir);
    expect(again.get().models).toStrictEqual({ brain: null, fast: null, memory: LOCAL });
    expect(brainOf(again).configError).toBe(CHOOSE_MODEL_AGAIN);
    again.save({ ...again.get(), usage: "voice" });
    expect(readFileSync(f.bad, "utf8")).toBe(f.text);
    expect(new SettingsStore(f.dir).get().models.memory).toBe(LOCAL);
  });
}

test("while the main choice is unreadable, a memory model that was cleared stays cleared", () => {
  const f = folder({ models: { brain: 5, memory: LOCAL } });
  const s = new SettingsStore(f.dir);
  expect(s.get().models.memory).toEqual(LOCAL);
  expect(s.save({ ...s.get(), models: { brain: null, fast: null, memory: null } }).ok).toBe(true);
  expect(s.save({ ...s.get(), usage: "voice" }).ok).toBe(true);
  const again = new SettingsStore(f.dir);
  expect(again.get().models.memory).toBeNull();
  expect(again.modelsUnread()).toBe(true);
});
