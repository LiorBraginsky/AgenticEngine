import { afterEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { CloudVoiceWorker, type CloudVoice } from "./cloud-worker.js";
import type { VoiceSettings } from "./session-deps.js";
import { VoiceHub, type VoiceHubOptions } from "./hub.js";
import { speechModels } from "./speech-models.js";
import { ProcessVoiceWorker, type AbsentModels, type VoiceWorker, type WorkerEvent } from "./worker-host.js";

const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const WHISPER = { name: "Whisper large-v3-turbo" };
const POKKA = { name: "Pokka (one voice, 21 languages)" };
const HOLOS = { name: "HolosTTS (Ukrainian)" };
const UKRAINIAN_EARS = { name: "Parakeet TDT 0.6B v3 (Ukrainian fine-tune)" };
const SYSTEM = { name: "macOS system voice" };

const easy = (): VoiceSettings => ({ stt: "whisper-large-v3-turbo", tts: { en: "pokka", uk: "pokka" }, added: ["uk", "en"], replyLang: "auto" });
const manual = (): VoiceSettings => ({ ...easy(), tts: { en: "pokka", uk: "holos-uk" }, listen: { uk: "parakeet-tdt-0.6b-v3-uk" } });

const hubs: VoiceHub[] = [];
afterEach(() => {
  for (const h of hubs.splice(0)) h.stop();
});

function hub(settings: () => VoiceSettings, more: { absent?: AbsentModels; cloud?: CloudVoice } = {}): VoiceHub {
  const opts: VoiceHubOptions = {
    settings,
    createWorker: () => new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"], more.absent ? { absent: more.absent } : {}),
    ...more,
  };
  const made = new VoiceHub(opts);
  hubs.push(made);
  return made;
}

test("Easy: one model listens and one speaks every added language, before and after they load", async () => {
  const h = hub(easy);
  const expected = { hears: WHISPER, hearsAgain: [], speaks: [{ langs: ["uk", "en"], model: POKKA }] };
  expect(h.speechModels()).toEqual(expected);
  await h.prewarm();
  expect(h.speechModels()).toEqual(expected);
});

test("Manual: a language with models of its own is named with them", async () => {
  const h = hub(manual);
  await h.prewarm();
  expect(h.speechModels()).toEqual({
    hears: WHISPER,
    hearsAgain: [{ lang: "uk", model: UKRAINIAN_EARS }],
    speaks: [{ langs: ["uk"], model: HOLOS }, { langs: ["en"], model: POKKA }],
  });
});

test("a model chosen during a talk is named only once it is the one that works", async () => {
  let settings = easy();
  const h = hub(() => settings);
  await h.prewarm();
  settings = manual();
  expect(h.speechModels()).toMatchObject({ hearsAgain: [], speaks: [{ langs: ["uk", "en"], model: POKKA }] });
  await h.prewarm();
  expect(h.speechModels()).toMatchObject({ hearsAgain: [{ lang: "uk", model: UKRAINIAN_EARS }], speaks: [{ langs: ["uk"], model: HOLOS }, { langs: ["en"], model: POKKA }] });
});

test("models that are not on the disk are not named as working: no ears, and the system voice speaks", async () => {
  const gone = new Set(["whisper-large-v3-turbo", "holos-uk", "parakeet-tdt-0.6b-v3-uk"]);
  const h = hub(manual, { absent: (ids) => ids.filter((id) => gone.has(id)) });
  expect(h.speechModels()).toStrictEqual({ hears: undefined, hearsAgain: [], speaks: [{ langs: ["uk"], model: SYSTEM }, { langs: ["en"], model: POKKA }] });
  gone.delete("whisper-large-v3-turbo");
  await h.prewarm();
  expect(h.speechModels()).toMatchObject({ hears: WHISPER, hearsAgain: [], speaks: [{ langs: ["uk"], model: SYSTEM }, { langs: ["en"], model: POKKA }] });
});

test("Cloud: the service's own model names; a language its voice does not know is told as the local voice, and leaving Cloud as the local models", async () => {
  let on = true;
  const cloud: CloudVoice = {
    hearing: () => (on ? { id: "speech:a", label: "Service A", model: "ears-3", hear: () => Promise.resolve({ text: "", lang: "" }) } : undefined),
    speaking: () => (on ? { id: "speech:b", label: "Service B", model: "voice-2", speaks: (l) => l === "en", speak: () => Promise.reject(new Error("down")) } : undefined),
  };
  const h = new VoiceHub({ settings: () => ({ ...easy(), ...(on ? { cloudHears: true } : {}) }), cloud, createWorker: () => new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"]) });
  hubs.push(h);
  await h.prewarm();
  expect(h.speechModels()).toEqual({
    hears: { name: "ears-3", via: "Service A" },
    hearsAgain: [],
    speaks: [{ langs: ["uk"], model: POKKA }, { langs: ["en"], model: { name: "voice-2", via: "Service B" } }],
  });
  on = false;
  await h.prewarm();
  expect(h.speechModels()).toEqual({ hears: WHISPER, hearsAgain: [], speaks: [{ langs: ["uk", "en"], model: POKKA }] });
});

test("a voice that fails is told with the one that stands in for it, or as silence", async () => {
  const tell: ((ev: WorkerEvent) => void)[] = [];
  const worker = { exited: false, pid: 1, ensureLoaded: () => Promise.resolve(), onEvent: (l: (ev: WorkerEvent) => void) => (tell.push(l), () => undefined), dispose: () => Promise.resolve() } as Partial<VoiceWorker> as VoiceWorker;
  const h = new VoiceHub({ settings: manual, createWorker: () => worker });
  hubs.push(h);
  await h.prewarm();
  const failed = (lang: string, model: string, fallback?: string): void => tell.forEach((l) => l({ ev: "warning", message: "failed", lang, model, fallback }));
  failed("uk", "holos-uk", "macos-say");
  failed("en", "pokka");
  expect(h.speechModels()).toMatchObject({ speaks: [{ langs: ["uk"], model: SYSTEM, insteadOf: HOLOS }, { langs: ["en"], model: undefined, insteadOf: POKKA }] });
  tell.forEach((l) => l({ ev: "loaded", model: "holos-uk" }));
  expect(h.speechModels()).toMatchObject({ speaks: [{ langs: ["uk"], model: HOLOS }, { langs: ["en"], insteadOf: POKKA }] });
});

test("a language moved to another model that is loaded already is named with that one", async () => {
  let settings: VoiceSettings = { ...easy(), added: ["de", "pl"], tts: { de: "pokka", pl: "pokka" }, listen: { de: "parakeet-tdt-0.6b-v3", pl: "parakeet-tdt-0.6b-v3" } };
  const h = hub(() => settings);
  const again = (): unknown => {
    const now = h.speechModels();
    return typeof now === "string" ? now : now.hearsAgain.map((a) => a.lang);
  };
  await h.prewarm();
  expect(again()).toEqual(["de", "pl"]);
  settings = { ...settings, listen: { pl: "parakeet-tdt-0.6b-v3" } };
  await h.prewarm();
  expect(again()).toEqual(["pl"]);
});

function scripted(onLoad: string): ProcessVoiceWorker {
  const code = `import sys,json
for line in sys.stdin:
    r=json.loads(line)
    ${onLoad}
    sys.stdout.flush()`;
  return new ProcessVoiceWorker(["python3", "-c", code]);
}

test("a second listening model that could not load is not named as listening", async () => {
  const h = new VoiceHub({
    settings: manual,
    createWorker: () => scripted(`print(json.dumps({"ev":"warning","message":"x failed to load","model":"parakeet-tdt-0.6b-v3-uk"})); print(json.dumps({"id":r["id"],"ok":True,"degraded":True}))`),
  });
  hubs.push(h);
  await h.prewarm();
  expect(h.speechModels()).toMatchObject({ hears: WHISPER, hearsAgain: [] });
});

test("voice whose first load failed is said as failed", async () => {
  const h = new VoiceHub({ settings: easy, createWorker: () => scripted(`print(json.dumps({"id":r["id"],"error":"stt failed to load"}))`) });
  hubs.push(h);
  await h.prewarm();
  expect(h.speechModels()).toBe("failed");
});

test("a cloud voice that is down is down for every language it speaks", async () => {
  const cloud: CloudVoice = {
    hearing: () => undefined,
    speaking: () => ({ id: "speech:b", label: "Service B", model: "voice-2", speaks: () => true, speak: () => Promise.reject(new Error("down")) }),
  };
  const locals = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"]);
  const h = new VoiceHub({ settings: manual, cloud, createWorker: () => locals });
  hubs.push(h);
  await h.prewarm();
  const both = new CloudVoiceWorker(locals, cloud, manual);
  const seen: WorkerEvent[] = [];
  both.onEvent((ev) => seen.push(ev));
  await both.tts("Hello.", "en", () => undefined).done;
  const warning = seen.find((ev) => ev.ev === "warning");
  expect(warning).toMatchObject({ model: "speech:b", lang: "en" });
  const instead = (lang: string, model: string): string | undefined => (warning?.ev === "warning" && lang === warning.lang && model === warning.model ? (warning.fallback ?? undefined) : undefined);
  const SERVICE = { name: "voice-2", via: "Service B" };
  expect(speechModels({ chosen: manual(), running: undefined, hearing: undefined, speaking: cloud.speaking(), absent: () => [], fallbackFor: instead }).speaks).toEqual([
    { langs: ["uk"], model: HOLOS, insteadOf: SERVICE },
    { langs: ["en"], model: POKKA, insteadOf: SERVICE },
  ]);
});

test("voice switched off is said as off", () => {
  const h = hub(easy);
  h.setEnabled(false);
  expect(h.speechModels()).toBe("off");
});
