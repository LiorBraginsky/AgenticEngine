/**
 * Producer → consumer across the daemon/overlay boundary (CLAUDE.md gate 2): the real daemon's
 * revision check on PUT /settings, used by the overlay's own writers. Each test lets a second
 * writer's change land between a writer's GET and its PUT and expects both changes stored.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeEnginePill } from "../appearance/engine.js";
import { writeEngineUsage } from "../onboarding/usage.js";
import { writeEnginePresence } from "../presence/engine-sync.js";
import { loadSettings, saveSettings, type SettingsApiDeps } from "./api.js";
import { createSettingsController, type Timers } from "./controller.js";
import type { EngineSettings } from "./types.js";

let dataDir: string;
let prevDataDir: string | undefined;
/**
 * The daemon is loaded by a computed path, so the overlay's DOM-typed typecheck (which covers
 * this folder's tests) does not follow the import into the daemon's Bun-typed sources.
 */
interface RunningDaemon { port: number; stop(force: boolean): Promise<void> }
interface DaemonModule {
  startDaemon(port: number, a: undefined, b: undefined, c: null, opts: { env: Record<string, string | undefined>; keyStatus: () => "missing" }): RunningDaemon;
}
interface TokenModule { TokenStore: new (dataDir: string) => { token(): string } }
const DAEMON_SRC = ["..", "..", "..", "..", "apps", "daemon", "src"].join("/");
let daemon: RunningDaemon;
let token: string;
let root: HTMLElement | null = null;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "settings-rev-overlay-"));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = (await import(`${DAEMON_SRC}/index.js`)) as DaemonModule;
  const { TokenStore } = (await import(`${DAEMON_SRC}/../../../packages/kernel/src/auth/token-store.js`)) as TokenModule;
  daemon = startDaemon(0, undefined, undefined, null, {
    // Prewarm off: the onboarding test turns voice on, and a unit test must not load voice models.
    env: { ...process.env, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE_PREWARM: "0" },
    keyStatus: () => "missing",
  });
  token = new TokenStore(dataDir).token();
});

afterEach(() => {
  root?.remove();
  root = null;
});

afterAll(async () => {
  await daemon.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const withOrigin: SettingsApiDeps["fetchFn"] = (u, i) =>
  fetch(u, { ...i, headers: { ...(i?.headers as Record<string, string>), origin: "tauri://localhost" } });
const api = (fetchFn: SettingsApiDeps["fetchFn"] = withOrigin): SettingsApiDeps => ({ fetchFn, baseUrl: `http://127.0.0.1:${daemon.port}`, token });

/** An api whose first PUT is held until `other` (a second writer) has finished its own write. */
function apiWithWriteInBetween(other: () => Promise<unknown>): { api: SettingsApiDeps; statuses: number[] } {
  let first = true;
  const statuses: number[] = [];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (u, i) => {
    if (i?.method === "PUT" && first) {
      first = false;
      await other();
    }
    const res = await withOrigin(u, i);
    if (i?.method === "PUT") statuses.push(res.status);
    return res;
  };
  return { api: api(fetchFn), statuses };
}

const stored = (): EngineSettings => JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as EngineSettings;

test("the real daemon's view carries a revision the overlay's client accepts, and a stale write comes back as conflict", async () => {
  const r = await loadSettings(api());
  expect(r.kind).toBe("ok");
  if (r.kind !== "ok") return;
  expect(typeof r.view.revision).toBe("string");
  const ok = await saveSettings(api(), { ...r.view.settings, voice: { ...r.view.settings.voice, replyLanguage: "en" } }, r.view.revision);
  expect(ok.kind).toBe("ok");
  const stale = await saveSettings(api(), { ...r.view.settings, agent: "llm" }, r.view.revision);
  expect(stale.kind).toBe("conflict");
  if (stale.kind !== "conflict") return;
  expect(stale.view.settings.voice.replyLanguage).toBe("en");
  expect(stale.view.revision).toBe(ok.kind === "ok" ? ok.view.revision : "");
  expect(stored().agent).not.toBe("llm");
});

test("two writers from the same stale copy: the pill position and the presence are both stored", async () => {
  const pill = { position: "bottom-left", custom: null, style: "compact" } as const;
  const w = apiWithWriteInBetween(() => writeEnginePill(api(), pill));
  expect(await writeEnginePresence(w.api, { mode: "voice-only", character: "ember" })).toBe(true);
  expect(w.statuses).toEqual([412, 200]);
  expect(stored().presence).toEqual({ mode: "voice-only", character: "ember" });
  expect((stored().appearance as { pill: unknown }).pill).toEqual(pill);
});

test("onboarding's write keeps a presence change that lands in between", async () => {
  // Not the default presence and not what the test above left: the in-between write must change something in any order.
  const w = apiWithWriteInBetween(() => writeEnginePresence(api(), { mode: "voice-only", character: "bit" }));
  expect(await writeEngineUsage(w.api, { usage: "voice" })).toBe("ok");
  expect(w.statuses).toEqual([412, 200]);
  expect(stored().usage).toBe("voice");
  expect(stored().voice.enabled).toBe(true);
  expect(stored().presence).toEqual({ mode: "voice-only", character: "bit" });
});

test("the Settings window's autosave keeps its edit and a write that lands between its GET and PUT", async () => {
  const w = apiWithWriteInBetween(() => writeEnginePresence(api(), { mode: "voice-only", character: "ember" }));
  root = document.createElement("div");
  document.body.appendChild(root);
  const noTimers: Timers = { set: () => 0, clear: () => undefined };
  const c = createSettingsController({ api: w.api, root, timers: noTimers });
  await c.load();
  const select = root.querySelector<HTMLSelectElement>('[name="replyLanguage"]');
  if (!select) throw new Error("no reply language field");
  select.value = "uk";
  select.dispatchEvent(new window.Event("change") as unknown as Event);
  await c.flush();
  expect(w.statuses).toEqual([412, 200]);
  expect(stored().voice.replyLanguage).toBe("uk");
  expect(stored().presence.mode).toBe("voice-only");
});
