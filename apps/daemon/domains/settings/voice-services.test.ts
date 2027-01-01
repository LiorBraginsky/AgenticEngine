import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addLanguage, checkReply, ServiceTerms, VOICE_LANGUAGES, type SettingsView, type VoiceServiceView } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { CHAT_CONNECTIONS, ModelLedger, SPEECH_ADAPTERS, SpeechServices, type SpeechAdapter } from "../models/index.js";
import { speechSecretName } from "../secrets/index.js";
import { handleSettingsHttp, type KeyState } from "./http-routes.js";
import { defaultSettings, type EngineSettings } from "./schema.js";
import { SettingsStore } from "./store.js";
import { VoiceConnections } from "./voice-services.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function connections(adapters: readonly SpeechAdapter[], settings: EngineSettings = defaultSettings(), key: KeyState = "missing"): VoiceConnections {
  const db = new Database(":memory:");
  closers.push(() => db.close());
  return new VoiceConnections({ speech: new SpeechServices({ adapters, ledger: new ModelLedger(db) }), settings: () => settings, keyStatus: () => key });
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
  expect(openai?.terms).toEqual({ text: expect.stringMatching(/not keep your recordings\. It keeps messages and answers for up to 30 days.* or longer/), at: "https://developers.openai.com/api/docs/guides/your-data", brief: expect.objectContaining({ badge: "Recordings not kept", line: "Messages kept up to 30 days" }) });
});

test("a service with a starter voice names the languages it lists, which is not what the voice may speak", () => {
  const starter = { id: "ann", name: "Ann" };
  const lists = (lang: string) => ["fr", "uk", "xx"].includes(lang);
  expect(listed(connections([{ ...fake, starter, lists }]), "fake")?.starter).toEqual({ ...starter, languages: ["uk", "fr"] });
  expect(listed(connections([{ ...fake, starter }]), "fake")?.starter?.languages).toHaveLength(VOICE_LANGUAGES.length);
  expect(listed(connections([fake]), "fake")).not.toHaveProperty("starter");
});

test("the service speaks every language except those kept on this Mac, and Settings names who speaks each", async () => {
  const settings = defaultSettings();
  settings.voice.tts.languages = { en: "pokka", uk: "holos-uk", pl: "pokka" };
  settings.voice.mode = "cloud";
  settings.voice.cloud = { services: ["xai"], speak: { service: "xai", voice: "eve", name: "Eve" } };
  const speaks = (lang: string) => connections(SPEECH_ADAPTERS, settings, "present").speaking()?.speaks(lang);
  expect([speaks("en"), speaks("uk"), speaks("pl")]).toEqual([true, true, true]);
  settings.voice.cloud.localLanguages = ["uk"];
  expect([speaks("en"), speaks("uk"), speaks("pl")]).toEqual([true, false, true]);

  const dir = mkdtempSync(join(tmpdir(), "voice-kept-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const tokenStore = new TokenStore(dir);
  const headers = { authorization: `Bearer ${tokenStore.token()}`, origin: "tauri://localhost", host: "127.0.0.1:7777" };
  const res = await handleSettingsHttp(new Request("http://127.0.0.1:7777/settings/turns", { headers }), 7777, {
    settings: new SettingsStore(dir), tokenStore, keyStatus: () => "present", bootLayer: { applied: [], overriddenByEnv: [] },
    appliedSettings: () => settings, env: {}, voiceServices: connections(SPEECH_ADAPTERS, settings, "present"),
  });
  expect(await res.json()).toMatchObject({ voice: { tts: { en: "Grok", uk: "holos-uk", pl: "Grok" } } });
});

test("a service that needs no key names no key provider", () => {
  const settings = defaultSettings();
  const cloud = { services: ["custom"], custom: { baseUrl: "http://127.0.0.1:9/v1" } };
  const custom = listed(connections(SPEECH_ADAPTERS, { ...settings, voice: { ...settings.voice, mode: "cloud", cloud } }), "custom");
  expect(custom).toMatchObject({ key: "present", connected: true });
  expect(custom).not.toHaveProperty("keyProvider");
  expect(listed(connections([fake]), "fake")?.keyProvider).toBe("speech:fake");
});

test("a Grok key saved for chat makes nothing hear or speak by itself: only connecting and choosing does", () => {
  const at = (voice: Partial<EngineSettings["voice"]>): VoiceConnections => {
    const settings = defaultSettings();
    return connections(SPEECH_ADAPTERS, { ...settings, voice: { ...settings.voice, enabled: true, ...voice } }, "present");
  };
  for (const untouched of [at({}), at({ mode: "cloud" }), at({ mode: "cloud", cloud: { services: [] } })]) {
    expect(listed(untouched, "xai")).toMatchObject({ key: "present", connected: false, keyProvider: "model:xai" });
    expect([untouched.hearing(), untouched.speaking()]).toStrictEqual([undefined, undefined]);
  }
  const connected = at({ mode: "cloud", cloud: { services: ["xai"] } });
  expect(listed(connected, "xai")).toMatchObject({ connected: true });
  expect([connected.hearing(), connected.speaking()]).toStrictEqual([undefined, undefined]);
  const chosen = at({ mode: "cloud", cloud: { services: ["xai"], hear: { service: "xai" }, speak: { service: "xai", voice: "eve", name: "Eve" } } });
  expect([chosen.hearing()?.label, chosen.speaking()?.label]).toEqual(["Grok", "Grok"]);
});

test("Grok's voice says the same about kept data as its chat, and starts with a voice that does not list Ukrainian", () => {
  const kept = CHAT_CONNECTIONS.find((c) => c.id === "xai")?.rows[0]?.dataCondition;
  if (!kept) throw new Error("the chat says nothing about kept data");
  const grok = listed(connections(SPEECH_ADAPTERS), "xai");
  expect(grok?.terms).toEqual({ text: `xAI keeps your requests and its replies for ${kept.keptDays} days, unless ${kept.setting} is on in ${kept.changeIn}. It asks you not to send personal data unless that is on.`, at: kept.changeAt, brief: expect.objectContaining({ badge: `Usually kept ${kept.keptDays} days`, line: "xAI asks: send no personal data" }) });
  expect(grok?.starter).toMatchObject({ id: "eve", name: "Eve" });
  expect(grok?.starter?.languages).toContain("en");
  expect(grok?.starter?.languages).not.toContain("uk");
});

test("Google's saved key alone makes it neither hear nor speak; only a connected and chosen service does", () => {
  const settings = defaultSettings();
  settings.voice.mode = "cloud";
  const db = new Database(":memory:");
  closers.push(() => db.close());
  const google = new VoiceConnections({
    speech: new SpeechServices({ adapters: SPEECH_ADAPTERS, ledger: new ModelLedger(db), resolveKey: () => "k-1" }),
    settings: () => settings,
    keyStatus: () => "present",
  });
  const uses = () => [google.hearing()?.label, google.speaking()?.label];
  expect(listed(google, "google")).toMatchObject({ key: "present", keyProvider: "google", connected: false });
  expect(uses()).toStrictEqual([undefined, undefined]);
  const chosen = { hear: { service: "google" }, speak: { service: "google", voice: "Kore", name: "Kore" } };
  settings.voice.cloud = { services: [], ...chosen };
  expect(uses()).toStrictEqual([undefined, undefined]);
  settings.voice.cloud = { services: ["google"], ...chosen };
  expect(uses()).toStrictEqual(["Gemini", "Gemini"]);
  settings.voice.mode = "easy";
  expect(uses()).toStrictEqual([undefined, undefined]);
});

test("only the default language is no hint; a language added in Settings reaches the next phrase", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-hints-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SettingsStore(dir);
  const settings = defaultSettings();
  settings.voice.mode = "cloud";
  settings.voice.cloud = { services: ["openai"], hear: { service: "openai" } };
  expect(store.save(settings)).toMatchObject({ ok: true });
  const hints: unknown[][] = [];
  const db = new Database(":memory:");
  closers.push(() => db.close());
  const connections = new VoiceConnections({
    speech: new SpeechServices({
      adapters: SPEECH_ADAPTERS,
      ledger: new ModelLedger(db),
      resolveKey: () => "k-1",
      fetch: (_url, init) => (hints.push((init?.body as FormData).getAll("languages[]")), Promise.resolve(Response.json({ text: "hi" }))),
    }),
    settings: () => store.get(),
    keyStatus: () => "present",
  });
  const phrase = () => connections.hearing()?.hear(new Int16Array([1]));
  await phrase();
  addLanguage(settings.voice, "uk");
  expect(store.save(settings)).toMatchObject({ ok: true });
  await phrase();
  expect(hints).toEqual([[], ["uk", "en"]]);
});

test("Google's words about the free tier cover what it is sent and what it answers", () => {
  expect(listed(connections(SPEECH_ADAPTERS), "google")?.terms).toEqual({ text: expect.stringContaining("uses what you send and what it answers"), at: "https://ai.google.dev/gemini-api/terms", brief: expect.objectContaining({ badge: "Free plan isn't private", line: "There, people may read your data" }) });
});

test("every service whose data terms were read says them shortly too: a badge of 4 words, a line of 6, up to 4 points", () => {
  const words = (text: string): number => text.split(" ").length;
  const read = connections(SPEECH_ADAPTERS).list().flatMap(({ id, terms }) => (terms === undefined ? [] : [{ id, brief: ServiceTerms.parse(terms).brief }]));
  expect(read.map(({ id }) => id).sort()).toEqual(["google", "openai", "xai"]);
  for (const { brief } of read) {
    if (brief === undefined) throw new Error("data terms without a short version");
    expect(words(brief.badge)).toBeLessThanOrEqual(4);
    expect(words(brief.line)).toBeLessThanOrEqual(6);
    expect(brief.points.length).toBeLessThanOrEqual(4);
  }
});
