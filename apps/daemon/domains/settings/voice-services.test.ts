import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type SettingsView, type VoiceServiceView } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { ModelLedger, SPEECH_ADAPTERS, SpeechServices, type SpeechAdapter } from "../models/index.js";
import { speechSecretName } from "../secrets/index.js";
import { handleSettingsHttp } from "./http-routes.js";
import { defaultSettings, type EngineSettings } from "./schema.js";
import { SettingsStore } from "./store.js";
import { VoiceConnections } from "./voice-services.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function connections(adapters: readonly SpeechAdapter[], settings: EngineSettings = defaultSettings()): VoiceConnections {
  const db = new Database(":memory:");
  closers.push(() => db.close());
  return new VoiceConnections({ speech: new SpeechServices({ adapters, ledger: new ModelLedger(db) }), settings: () => settings, keyStatus: () => "missing" });
}

function listed(voiceServices: VoiceConnections, id: string): VoiceServiceView | undefined {
  const services = voiceServices.list();
  expect(checkReply("settings.voice-services", 200, { services })).toMatchObject({ ok: true });
  return services.find((s) => s.id === id);
}

const fake: SpeechAdapter = {
  id: "fake",
  label: "Fake",
  secret: () => speechSecretName("fake"),
  speakModel: () => "loud-1",
  speak: () => Promise.resolve(),
  speaks: (lang, { model, voice }) => model === "loud-1" && voice === "ann" && ["fr", "uk", "xx"].includes(lang),
};

test("OpenAI's voice service and its key in Settings name one provider, and the service says what it does with audio", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-services-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokenStore = new TokenStore(dir);
  const settings = new SettingsStore(dir);
  const headers = { authorization: `Bearer ${tokenStore.token()}`, origin: "tauri://localhost", host: "127.0.0.1:7777" };
  const res = await handleSettingsHttp(new Request("http://127.0.0.1:7777/settings", { headers }), 7777, {
    settings,
    tokenStore,
    keyStatus: () => "missing",
    bootLayer: { applied: [], overriddenByEnv: [] },
    appliedSettings: () => settings.get(),
    env: {},
  });
  const { status } = (await res.json()) as SettingsView;
  const provider = status.keys.find((k) => k.name === "OPENAI_API_KEY")?.provider;
  const openai = listed(connections(SPEECH_ADAPTERS), "openai");
  expect(provider).toBeString();
  expect(openai?.keyProvider).toBe(provider);
  expect(openai?.terms).toEqual({ text: expect.stringContaining("does not keep"), at: "https://developers.openai.com/api/docs/guides/your-data" });
});

test("a service with a starter voice lists exactly the languages that voice speaks", () => {
  const starter = { id: "ann", name: "Ann" };
  expect(listed(connections([{ ...fake, starter }]), "fake")?.starter).toEqual({ ...starter, languages: ["uk", "fr"] });
  expect(listed(connections([fake]), "fake")).not.toHaveProperty("starter");
});

test("a service that needs no key names no key provider", () => {
  const settings = defaultSettings();
  const cloud = { services: ["custom"], custom: { baseUrl: "http://127.0.0.1:9/v1" } };
  const custom = listed(connections(SPEECH_ADAPTERS, { ...settings, voice: { ...settings.voice, mode: "cloud", cloud } }), "custom");
  expect(custom).toMatchObject({ key: "present", connected: true });
  expect(custom).not.toHaveProperty("keyProvider");
  expect(listed(connections([fake]), "fake")?.keyProvider).toBe("speech:fake");
});
