import { test, expect, beforeAll, afterAll, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { CHATGPT_OAUTH_ACCOUNT, keychainItem } from "../models/index.js";
import { changedSettingKeys, handleSettingsHttp, parseIfMatch } from "./http-routes.js";
import type { EngineSettings } from "./schema.js";
import { SettingsStore } from "./store.js";

let dataDir: string;
let prevDataDir: string | undefined;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "settings-rev-"));
  writeFileSync(join(dataDir, "auth-token"), token, { mode: 0o600 });
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE_PREWARM: "0" },
    keyStatus: () => "missing",
  });
});

afterAll(async () => {
  await server.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const url = () => `http://127.0.0.1:${server.port}/settings`;
const auth = () => ({ authorization: `Bearer ${token}` });
type View = { settings: { voice: { replyLanguage: string }; presence: { mode: string } }; revision: string; error?: string };
const get = async () => (await (await fetch(url(), { headers: auth() })).json()) as View;
const put = (body: unknown, ifMatch?: string) =>
  fetch(url(), { method: "PUT", headers: { ...auth(), ...(ifMatch === undefined ? {} : { "if-match": ifMatch }) }, body: JSON.stringify(body) });
const onDisk = () => readFileSync(join(dataDir, "settings.json"), "utf8");

test("the subscription becomes a choice once its sign-in is in the Keychain", async () => {
  const soon = async (): Promise<boolean | undefined> => {
    const view = (await (await fetch(url(), { headers: auth() })).json()) as { catalog: { providers: { connection: string; comingSoon?: boolean }[] } };
    return view.catalog.providers.find((p) => p.connection === "sign-in")?.comingSoon;
  };
  expect(await soon()).toBe(true);
  expect(await keychainItem(CHATGPT_OAUTH_ACCOUNT).write("saved")).toEqual({ ok: true });
  expect(await soon()).toBe(false);
});

test("GET carries the revision in the body and as the ETag; it changes only with the content", async () => {
  const res = await fetch(url(), { headers: auth() });
  const body = (await res.json()) as View;
  expect(body.revision).toMatch(/^[0-9a-f]{16}$/);
  expect(res.headers.get("etag")).toBe(`"${body.revision}"`);
  expect((await get()).revision).toBe(body.revision);

  const saved = await put({ ...body.settings, voice: { ...body.settings.voice, replyLanguage: "uk" } });
  expect(saved.status).toBe(200);
  const after = (await saved.json()) as View;
  expect(after.revision).not.toBe(body.revision);
  expect(saved.headers.get("etag")).toBe(`"${after.revision}"`);

  const back = (await (await put(body.settings)).json()) as View;
  expect(back.revision).toBe(body.revision);
});

test("PUT with the current revision saves; with a stale one → 412, nothing written, current view in the body", async () => {
  const first = await get();
  const ok = await put({ ...first.settings, voice: { ...first.settings.voice, replyLanguage: "en" } }, `"${first.revision}"`);
  expect(ok.status).toBe(200);
  const current = (await ok.json()) as View;
  const fileBefore = onDisk();

  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  let stale: Response;
  try {
    stale = await put({ ...first.settings, presence: { ...first.settings.presence, mode: "voice" } }, `"${first.revision}"`);
    const again = await put({ ...current.settings, usage: "voice", voice: { ...current.settings.voice, enabled: true } }, `"${current.revision}"`);
    expect(again.status).toBe(200);
    await put(current.settings);
  } finally {
    spy.mockRestore();
  }
  expect(lines.filter((l) => l.startsWith("[settings] save"))).toEqual([
    "[settings] save refused: the writer's copy was stale (412)",
    "[settings] saved: usage, voice.enabled",
    "[settings] saved: usage, voice.enabled",
  ]);
  expect(stale.status).toBe(412);
  const body = (await stale.json()) as View;
  expect(body.error).toBe("conflict");
  expect(body.revision).toBe(current.revision);
  expect(body.settings.voice.replyLanguage).toBe("en");
  expect(stale.headers.get("etag")).toBe(`"${current.revision}"`);
  expect(onDisk()).toBe(fileBefore);
  expect((await get()).revision).toBe(current.revision);
});

test("a stale write is refused before validation (412, not 400)", async () => {
  const res = await put({ models: { brain: "openai-compat:x@nowhere" } }, '"0000000000000000"');
  expect(res.status).toBe(412);
});

test("PUT without If-Match is accepted as before, whatever was read", async () => {
  const before = await get();
  const res = await put({ ...before.settings, voice: { ...before.settings.voice, replyLanguage: "uk" } });
  expect(res.status).toBe(200);
  expect(((await res.json()) as View).settings.voice.replyLanguage).toBe("uk");
});

test("If-Match forms: unquoted, weak, a list, and * all match the current revision", async () => {
  for (const form of [(r: string) => r, (r: string) => `W/"${r}"`, (r: string) => `"nope", "${r}"`, () => "*"]) {
    const cur = await get();
    const res = await put(cur.settings, form(cur.revision));
    expect(res.status).toBe(200);
  }
  expect(parseIfMatch(null)).toBeUndefined();
  expect(parseIfMatch("  ")).toEqual([]);
  expect(parseIfMatch('"a", W/"b",c')).toEqual(["a", "b", "c"]);
});

test("an If-Match with no usable tag is refused, not treated as no header", async () => {
  const before = await get();
  for (const empty of ['""', ",", 'W/""']) {
    const res = await put({ ...before.settings, voice: { ...before.settings.voice, replyLanguage: "en" } }, empty);
    expect(res.status).toBe(412);
  }
  expect((await get()).revision).toBe(before.revision);
});

test("settings replies are never cached", async () => {
  const res = await fetch(url(), { headers: auth() });
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect((await put({}, '"0000000000000000"')).headers.get("cache-control")).toBe("no-store");
});

test("token and Origin still come first: a stale write without a token is 401, from a foreign origin 403", async () => {
  const noTok = await fetch(url(), { method: "PUT", headers: { "if-match": '"0000000000000000"' }, body: "{}" });
  expect(noTok.status).toBe(401);
  const foreign = await fetch(url(), { method: "PUT", headers: { ...auth(), origin: "http://evil.example", "if-match": "*" }, body: "{}" });
  expect(foreign.status).toBe(403);
});

test("the preflight lets the overlay send If-Match (a webview refuses the PUT otherwise)", async () => {
  const res = await fetch(url(), {
    method: "OPTIONS",
    headers: { origin: "tauri://localhost", "access-control-request-method": "PUT", "access-control-request-headers": "authorization,content-type,if-match" },
  });
  expect(res.status).toBe(204);
  const allowed = (res.headers.get("access-control-allow-headers") ?? "").split(",").map((h) => h.trim().toLowerCase());
  expect(allowed).toEqual(expect.arrayContaining(["authorization", "content-type", "if-match"]));
});

test("store: a refused write notifies no subscriber; an accepted one notifies once; the revision survives a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-rev-store-"));
  try {
    const store = new SettingsStore(dir);
    let heard = 0;
    store.subscribe(() => heard++);
    const rev0 = store.revision();
    const s = store.get();
    const stale = store.save({ ...s, voice: { ...s.voice, replyLanguage: "uk" } }, { ifRevision: ["0000000000000000"] });
    expect(stale.ok).toBe(false);
    expect(stale.ok === false && stale.conflict).toBe(true);
    expect(heard).toBe(0);
    expect(store.revision()).toBe(rev0);
    expect(store.get().voice.replyLanguage).toBe(s.voice.replyLanguage);

    expect(store.save({ ...s, voice: { ...s.voice, replyLanguage: "uk" } }, { ifRevision: [rev0] }).ok).toBe(true);
    expect(heard).toBe(1);
    expect(store.revision()).not.toBe(rev0);
    const bad = store.save({ models: { brain: "openai-compat:x@nowhere" } }, { ifRevision: [store.revision()] });
    expect(bad.ok === false && bad.conflict).toBeFalsy();
    expect(new SettingsStore(dir).revision()).toBe(store.revision());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("changedSettingKeys names what changed and never a value or a name the user chose", async () => {
  const settings = (await get()).settings as unknown as EngineSettings;
  expect(changedSettingKeys(settings, settings)).toEqual([]);
  const next = {
    ...settings,
    hotkeys: { ...settings.hotkeys, voice: "Alt+J" },
    endpoints: { "my-private-box": { baseUrl: "http://10.0.0.7:1234/v1", profile: "generic" } },
  } as EngineSettings;
  const names = changedSettingKeys(settings, next);
  expect(names).toEqual(["endpoints", "hotkeys.voice"]);
  expect(names.join(" ")).not.toContain("my-private-box");
});

test("a settings save can neither give nor drop the consent to use a plan, and a damaged one reads as none", async () => {
  const consent = "a".repeat(64);
  const { settings } = await get();
  expect((await put({ ...settings, planConsent: consent })).status).toBe(200);
  expect(onDisk()).not.toContain("planConsent");

  const dir = mkdtempSync(join(tmpdir(), "settings-plan-"));
  try {
    const store = new SettingsStore(dir);
    expect(store.save({ ...store.get(), planConsent: consent }).ok).toBe(true);
    expect(new SettingsStore(dir).get().planConsent).toBe(consent);
    const tokenStore = new TokenStore(dir);
    const headers = { host: "127.0.0.1:7777", authorization: `Bearer ${tokenStore.token()}` };
    const save = new Request("http://127.0.0.1:7777/settings", { method: "PUT", headers, body: JSON.stringify({ ...store.get(), planConsent: undefined, usage: "keyboard" }) });
    const deps = { settings: store, tokenStore, keyStatus: () => "missing" as const, bootLayer: { applied: [], overriddenByEnv: [] }, appliedSettings: () => store.get(), env: {} };
    expect((await handleSettingsHttp(save, 7777, deps)).status).toBe(200);
    expect([store.get().planConsent, store.get().usage]).toStrictEqual([consent, "keyboard"]);
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...store.get(), planConsent: 5, usage: "voice" }));
    const damaged = new SettingsStore(dir);
    expect([damaged.loadError, damaged.get().planConsent, damaged.get().usage]).toStrictEqual([null, undefined, "voice"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a settings save sets limits but not what the person was already told", async () => {
  const { settings } = await get();
  expect((await put({ ...settings, limits: { usd: { task: 5 }, told: { month: "2026-12", usd: { task: 5 } } } })).status).toBe(200);
  expect((await get()).settings).toMatchObject({ limits: { usd: { task: 5 } } });
  expect(onDisk()).not.toContain("told");
});

test("a general save does not change how tasks work", async () => {
  const { settings } = await get();
  const saved = await put({ ...settings, tasks: { mode: "manual" } });
  expect(saved.status).toBe(200);
  expect(new SettingsStore(dataDir).get().tasks.mode).toBe("auto");
});

test("a settings save sets how hard tasks think and leaves their mode; a save without tasks leaves both", async () => {
  const { settings } = await get();
  expect((await put({ ...settings, tasks: { mode: "manual", thinking: "careful" } })).status).toBe(200);
  expect(new SettingsStore(dataDir).get().tasks).toStrictEqual({ mode: "auto", thinking: "careful" });
  expect((await put({ ...(await get()).settings, tasks: undefined })).status).toBe(200);
  expect(new SettingsStore(dataDir).get().tasks).toStrictEqual({ mode: "auto", thinking: "careful" });
});
