import { test, expect } from "bun:test";
import { PresenceSync, readEnginePresence, samePresence, writeEnginePresence, type EnginePresence } from "./engine-sync.js";
import type { PresencePref } from "./prefs.js";
import { sampleView } from "../settings/fixtures.test-util.js";
import type { SettingsApiDeps } from "../settings/api.js";

interface Call { method: string; body?: unknown; auth?: string }

function fakeEngine(presence: unknown, opts: { getStatus?: number; putStatus?: number } = {}) {
  const view = sampleView();
  (view.settings as { presence: unknown }).presence = presence;
  const calls: Call[] = [];
  const api: SettingsApiDeps = {
    baseUrl: "http://127.0.0.1:7777",
    token: "TOK",
    timeoutMs: 1000,
    fetchFn: async (_url, init) => {
      const method = init?.method ?? "GET";
      const headers = init?.headers as Record<string, string> | undefined;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, body, auth: headers?.Authorization });
      const status = method === "PUT" ? (opts.putStatus ?? 200) : (opts.getStatus ?? 200);
      const out = method === "PUT" ? { ...view, settings: body } : view;
      return new Response(JSON.stringify(out), { status });
    },
  };
  return { api, calls };
}

test("reads the Engine's presence through the allowlist", async () => {
  expect(await readEnginePresence(fakeEngine({ mode: "voice-only", character: "bit" }).api)).toEqual({ mode: "voice-only", character: "bit" });
});

test("an Engine still set to the removed character mode reads as the orb", async () => {
  expect(await readEnginePresence(fakeEngine({ mode: "character", character: "bit" }).api)).toEqual({ mode: "orb", character: "bit", legacy: true });
});

test("unreachable or unauthorized Engine → undefined (keep the local copy)", async () => {
  expect(await readEnginePresence(fakeEngine({ mode: "orb", character: "ember" }, { getStatus: 401 }).api)).toBeUndefined();
  expect(await readEnginePresence(fakeEngine({ mode: "orb", character: "ember" }, { getStatus: 500 }).api)).toBeUndefined();
});

test("write replaces only presence and keeps every other setting", async () => {
  const { api, calls } = fakeEngine({ mode: "orb", character: "ember" });
  expect(await writeEnginePresence(api, { mode: "voice-only", character: "bit" })).toBe(true);
  const put = calls.find((c) => c.method === "PUT");
  expect(put).toBeDefined();
  const expected = { ...sampleView().settings, presence: { mode: "voice-only", character: "bit" } };
  expect(put!.body).toEqual(expected);
  expect(put!.auth).toBe("Bearer TOK");
});

test("no PUT when the Engine already has that presence", async () => {
  const { api, calls } = fakeEngine({ mode: "voice-only", character: "ember" });
  expect(await writeEnginePresence(api, { mode: "voice-only", character: "ember" })).toBe(true);
  expect(calls.map((c) => c.method)).toEqual(["GET"]);
});

test("a rejected or failed write reports false", async () => {
  expect(await writeEnginePresence(fakeEngine({ mode: "orb", character: "ember" }, { putStatus: 400 }).api, { mode: "voice-only", character: "ember" })).toBe(false);
  expect(await writeEnginePresence(fakeEngine({ mode: "orb", character: "ember" }, { getStatus: 401 }).api, { mode: "voice-only", character: "ember" })).toBe(false);
});

test("samePresence", () => {
  expect(samePresence({ mode: "orb", character: "ember" }, { mode: "orb", character: "ember" })).toBe(true);
  expect(samePresence({ mode: "orb", character: "ember" }, { mode: "orb", character: "bit" })).toBe(false);
});

// ── PresenceSync ──────────────────────────────────────────────────────────

const ORB: PresencePref = { mode: "orb", character: "ember" };
const ORB_BIT: PresencePref = { mode: "orb", character: "bit" };
const VOICE_BIT: PresencePref = { mode: "voice-only", character: "bit" };
const VOICE: PresencePref = { mode: "voice-only", character: "ember" };

function harness(opts: { engine: EnginePresence | undefined; local: PresencePref; hadLocal?: boolean; writeOk?: () => boolean }) {
  let engine: EnginePresence | undefined = opts.engine;
  let local = opts.local;
  const writes: PresencePref[] = [];
  const pendingWrites: Array<() => void> = [];
  let manual = false;
  const sync = new PresenceSync({
    read: async () => engine,
    write: (p) => {
      writes.push(p);
      const finish = (): boolean => {
        const ok = opts.writeOk?.() ?? true;
        if (ok) engine = p;
        return ok;
      };
      if (!manual) return Promise.resolve(finish());
      return new Promise((res) => pendingWrites.push(() => res(finish())));
    },
    local: () => local,
    hadLocalChoice: opts.hadLocal ?? true,
    applyFromEngine: (p) => { local = p; },
  });
  return {
    sync,
    writes,
    get engine() { return engine; },
    set engine(p) { engine = p; },
    get local() { return local; },
    setLocal(p: PresencePref) { local = p; },
    holdWrites() { manual = true; },
    releaseOne() { pendingWrites.shift()?.(); },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("pull applies the Engine's value", async () => {
  const h = harness({ engine: VOICE_BIT, local: ORB });
  await h.sync.pull();
  expect(h.local).toEqual(VOICE_BIT);
  expect(h.writes).toEqual([]);
});

test("first pull migrates a local choice when the Engine still has the default", async () => {
  const h = harness({ engine: ORB, local: VOICE_BIT, hadLocal: true });
  await h.sync.pull();
  expect(h.local).toEqual(VOICE_BIT);
  expect(h.engine).toEqual(VOICE_BIT);
});

test("no migration without a stored local choice", async () => {
  const h = harness({ engine: ORB, local: VOICE_BIT, hadLocal: false });
  await h.sync.pull();
  expect(h.local).toEqual(ORB);
});

test("a pick the Engine refused is retried on the next pull, not reverted", async () => {
  let up = false;
  const h = harness({ engine: ORB, local: ORB, writeOk: () => up });
  await h.sync.pull();
  h.setLocal(VOICE);
  await h.sync.choose(VOICE);
  expect(h.engine).toEqual(ORB);
  up = true;
  await h.sync.pull();
  expect(h.local).toEqual(VOICE);
  expect(h.engine).toEqual(VOICE);
});

test("a pull while a write is in flight never reverts the pick", async () => {
  const h = harness({ engine: ORB, local: ORB });
  await h.sync.pull();
  h.holdWrites();
  h.setLocal(ORB_BIT);
  const w = h.sync.choose(ORB_BIT);
  await h.sync.pull();
  expect(h.local).toEqual(ORB_BIT);
  h.releaseOne();
  await w;
  expect(h.engine).toEqual(ORB_BIT);
});

test("rapid picks are serialized and the latest wins", async () => {
  const h = harness({ engine: ORB, local: ORB });
  await h.sync.pull();
  h.holdWrites();
  const a = h.sync.choose(ORB_BIT);
  h.sync.choose(VOICE_BIT);
  h.sync.choose(VOICE);
  h.releaseOne();
  await tick();
  h.releaseOne();
  await a;
  expect(h.writes).toEqual([ORB_BIT, VOICE]);
  expect(h.engine).toEqual(VOICE);
});

test("unknown Engine value is ignored, not coerced", async () => {
  const h = harness({ engine: undefined, local: VOICE_BIT });
  await h.sync.pull();
  expect(h.local).toEqual(VOICE_BIT);
});

test("settings-window save repaints without pushing back, unless a local pick is pending", async () => {
  const h = harness({ engine: ORB, local: ORB });
  await h.sync.pull();
  h.sync.engineSaved(VOICE_BIT);
  expect(h.local).toEqual(VOICE_BIT);
  expect(h.writes).toEqual([]);

  h.holdWrites();
  h.setLocal(VOICE);
  const w = h.sync.choose(VOICE);
  h.sync.engineSaved(ORB_BIT);
  expect(h.local).toEqual(VOICE);
  h.releaseOne();
  await w;
});

test("readEnginePresence ignores an unknown mode", async () => {
  expect(await readEnginePresence(fakeEngine({ mode: "hologram", character: "bit" }).api)).toBeUndefined();
});

test("an Engine on the removed character look is written over even when it reads as the same orb", async () => {
  const { api, calls } = fakeEngine({ mode: "character", character: "ember" });
  expect(await writeEnginePresence(api, { mode: "orb", character: "ember" })).toBe(true);
  expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
  expect((calls[1]!.body as { presence: unknown }).presence).toEqual({ mode: "orb", character: "ember" });
});

test("first pull: an Engine on the old Ember look is a real choice, not the default to migrate over", async () => {
  const h = harness({ engine: { mode: "orb", character: "ember", legacy: true }, local: VOICE_BIT });
  await h.sync.pull();
  expect(h.writes).toEqual([]);
  expect(h.local).toEqual({ mode: "orb", character: "ember" }); // the Engine's look, now the orb
});

test("an Engine still on the old look with the same look here is stored as the orb", async () => {
  const h = harness({ engine: { mode: "orb", character: "ember", legacy: true }, local: { mode: "orb", character: "ember" } });
  await h.sync.pull();
  expect(h.writes).toEqual([{ mode: "orb", character: "ember" }]);
});

test("a settings reply without presence does not throw when saving a look", async () => {
  const view = sampleView();
  delete (view.settings as { presence?: unknown }).presence;
  const api: SettingsApiDeps = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: async () => new Response(JSON.stringify(view), { status: 200 }),
  };
  expect(await writeEnginePresence(api, { mode: "orb", character: "ember" })).toBe(true);
});
