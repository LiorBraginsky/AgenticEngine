import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type HttpRouteId } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { handleSettingsHttp } from "./index.js";
import type { VoiceServices, VoiceServicesDeps } from "./voice-services-routes.js";

let dir: string;
let tokenStore: TokenStore;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "voice-services-"));
  tokenStore = new TokenStore(dir);
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const asked: unknown[][] = [];
const services: VoiceServices = {
  list: () => [{ id: "fake", label: "Fake", hears: true, speaks: true, listsVoices: true, key: "present", connected: true }],
  keyName: () => undefined,
  hearing: () => undefined,
  speaking: () => undefined,
  voices: (...a) => {
    asked.push(a);
    return Promise.resolve({ reachable: true, voices: [{ id: "v1", name: "Anna", sample: true }], next: "2" });
  },
  sample: (...a) => {
    asked.push(a);
    return Promise.resolve({ ok: true, type: "audio/mpeg", audio: "AAAA" });
  },
};

async function get(id: HttpRouteId, path: string, more: VoiceServicesDeps = {}): Promise<[number, unknown]> {
  const deps = { tokenStore, ...more } as unknown as Parameters<typeof handleSettingsHttp>[2];
  const headers = { authorization: `Bearer ${tokenStore.token()}`, origin: "tauri://localhost", host: "127.0.0.1:7777" };
  const res = await handleSettingsHttp(new Request(`http://127.0.0.1:7777${path}`, { headers }), 7777, deps);
  const body: unknown = await res.json();
  if (res.ok) expect(checkReply(id, res.status, body)).toMatchObject({ ok: true });
  return [res.status, body];
}

test("with no service built in, the list is empty and nothing can be asked for", async () => {
  expect(await get("settings.voice-services", "/settings/voice-services")).toEqual([200, { services: [] }]);
  expect(await get("settings.voice-services-voices", "/settings/voice-services/voices?service=fake")).toEqual([400, { error: "unknown_service" }]);
  expect(await get("settings.voice-sample", "/settings/voice-sample?service=fake&voice=v1")).toEqual([400, { error: "unknown_service" }]);
  expect(await get("settings.voice-sample", "/settings/voice-sample?model=kokoro-en")).toEqual([200, { ok: false, reason: "unavailable" }]);
});

test("a service lists its voices page by page and plays a sample", async () => {
  const deps = { voiceServices: services };
  expect((await get("settings.voice-services", "/settings/voice-services", deps))[1]).toEqual({ services: services.list() });
  const [status, page] = await get("settings.voice-services-voices", "/settings/voice-services/voices?service=fake&q=ann&cursor=1", deps);
  expect([status, page]).toEqual([200, { reachable: true, voices: [{ id: "v1", name: "Anna", sample: true }], next: "2" }]);
  expect(await get("settings.voice-sample", "/settings/voice-sample?service=fake&voice=v1", deps)).toEqual([200, { ok: true, type: "audio/mpeg", audio: "AAAA" }]);
  expect(asked).toEqual([["fake", "ann", "1"], ["fake", "v1"]]);
});

test("a local voice is asked for by its model", async () => {
  const localSample: VoiceServicesDeps["localSample"] = (model, voice) => Promise.resolve({ ok: true, type: "audio/wav", audio: btoa(`${model}/${voice}`) });
  const [, body] = await get("settings.voice-sample", "/settings/voice-sample?model=many&voice=anna", { localSample });
  expect(body).toEqual({ ok: true, type: "audio/wav", audio: btoa("many/anna") });
});

test("a question that names nothing, two things or something far too long is refused", async () => {
  const deps = { voiceServices: services };
  for (const query of ["", "?service=fake", "?service=fake&model=kokoro-en&voice=v", `?service=fake&voice=${"v".repeat(501)}`]) {
    expect(await get("settings.voice-sample", `/settings/voice-sample${query}`, deps)).toEqual([400, { error: "bad_query" }]);
  }
  expect((await get("settings.voice-services-voices", "/settings/voice-services/voices", deps))[0]).toBe(400);
});
