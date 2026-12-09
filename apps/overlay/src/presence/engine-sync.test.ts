import { test, expect } from "bun:test";
import { readEnginePresence, samePresence, writeEnginePresence } from "./engine-sync.js";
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
  expect(await readEnginePresence(fakeEngine({ mode: "character", character: "bit" }).api)).toEqual({ mode: "character", character: "bit" });
  expect(await readEnginePresence(fakeEngine({ mode: "<x>", character: "bit" }).api)).toEqual({ mode: "orb", character: "bit" });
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
  const { api, calls } = fakeEngine({ mode: "character", character: "ember" });
  expect(await writeEnginePresence(api, { mode: "character", character: "ember" })).toBe(true);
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
