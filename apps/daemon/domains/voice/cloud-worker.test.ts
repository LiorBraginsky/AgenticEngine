import { describe, expect, spyOn, test } from "bun:test";
import { SpeechError, type CloudHearing, type CloudSpeaking } from "../models/index.js";
import { CLOUD_RETRY_MS, CloudVoiceWorker } from "./cloud-worker.js";
import type { LoadConfig, VoiceWorker, WorkerEvent } from "./worker-host.js";

const CFG: LoadConfig = { stt: "local-ears", tts: { en: "local-voice", uk: "local-uk" } };
const PCM = new Int16Array(160);

function setup(over: { load?: () => Promise<void>; hear?: CloudHearing["hear"]; speak?: CloudSpeaking["speak"]; speaks?: CloudSpeaking["speaks"] } = {}) {
  const log: string[] = [];
  const events: WorkerEvent[] = [];
  let clock = 0;
  const local: VoiceWorker = {
    ensureLoaded: (cfg) => (log.push(`load ${cfg.cloudHears ? "without ears" : cfg.stt}`), cfg.cloudHears ? Promise.resolve() : (over.load?.() ?? Promise.resolve())),
    vad: () => Promise.resolve([]),
    vadReset: () => Promise.resolve(),
    turn: () => Promise.resolve(1),
    stt: () => (log.push("local heard"), Promise.resolve({ text: "local", lang: "en" })),
    tts: (text, _lang, onChunk, speed, voiceOf) => (log.push(`local says ${text}${speed ? ` ${speed}` : ""}${voiceOf ? ` as ${voiceOf}` : ""}`), onChunk(PCM), { done: Promise.resolve(), cancel: () => log.push("local cancelled") }),
    onEvent: () => () => undefined,
    exited: false,
    pid: 1,
    dispose: () => Promise.resolve(),
  };
  const cloud = {
    hear: over.hear,
    speak: over.speak,
    hearing: () => (cloud.hear ? { id: "speech:x", label: "Ex", hear: cloud.hear } : undefined),
    speaking: () => (cloud.speak ? { id: "speech:x", label: "Ex", speaks: over.speaks ?? (() => true), speak: cloud.speak } : undefined),
  };
  const worker = new CloudVoiceWorker(local, cloud, () => CFG, () => clock);
  worker.onEvent((e) => events.push(e));
  return { worker, local, cloud, log, events, later: (ms: number) => (clock += ms) };
}

test("a voice of this Mac is loaded ahead only for a language the service does not speak", async () => {
  const t = setup({ speak: () => Promise.resolve(), speaks: (lang) => lang === "en" });
  const asked: (readonly string[] | undefined)[] = [];
  t.local.ensureLoaded = (cfg) => (asked.push(cfg.speakFirst), Promise.resolve());
  t.local.warm = (lang) => t.log.push(`warm ${lang}`);
  await t.worker.ensureLoaded({ ...CFG, speakFirst: ["en"] });
  await t.worker.ensureLoaded({ ...CFG, speakFirst: ["uk"] });
  t.worker.warm("en");
  t.worker.warm("uk");
  expect(asked).toEqual([[], ["uk"]]);
  expect(t.log).toEqual(["warm uk"]);
});

describe("hearing", () => {
  test("the service hears; leaving Cloud during a talk stops sending at once and loads the local model", async () => {
    const t = setup({ hear: () => Promise.resolve({ text: "cloud", lang: "uk" }) });
    await t.worker.ensureLoaded({ ...CFG, cloudHears: true });
    expect(await t.worker.stt(PCM, "")).toEqual({ text: "cloud", lang: "uk" });
    expect(t.worker.sendsAudioAway).toBe(true);
    t.cloud.hear = undefined;
    expect(await t.worker.stt(PCM, "")).toEqual({ text: "local", lang: "en" });
    expect((await t.worker.stt(PCM, "")).text).toBe("local");
    expect(t.log).toEqual(["load without ears", "load local-ears", "local heard", "local heard"]);
  });

  test("a phrase the service was already hearing still counts when the person leaves Cloud meanwhile", async () => {
    const answer = Promise.withResolvers<{ text: string; lang: string }>();
    const t = setup({ hear: () => answer.promise });
    const heard = t.worker.stt(PCM, "");
    t.cloud.hear = undefined;
    answer.resolve({ text: "yes", lang: "en" });
    expect(await heard).toEqual({ text: "yes", lang: "en" });
  });

  test("every phrase waits for the local model while it loads, and hears the real reason while it cannot", async () => {
    const files = Promise.withResolvers<void>();
    const t = setup({ load: () => files.promise });
    await t.worker.ensureLoaded({ ...CFG, cloudHears: true });
    const both = Promise.all([t.worker.stt(PCM, ""), t.worker.stt(PCM, "")]);
    await Promise.resolve();
    expect(t.log).not.toContain("local heard");
    files.resolve();
    expect((await both).map((h) => h.text)).toEqual(["local", "local"]);
    const failing = setup({ load: () => Promise.reject(new Error("not downloaded")) });
    await failing.worker.ensureLoaded({ ...CFG, cloudHears: true });
    await expect(failing.worker.stt(PCM, "")).rejects.toThrow("not downloaded");
    await expect(failing.worker.stt(PCM, "")).rejects.toThrow("not downloaded");
    expect(failing.log).not.toContain("local heard");
  });

  test("a failure says why and is not quietly heard by somebody else", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const t = setup({ hear: () => Promise.reject(new SpeechError("refused")) });
    await expect(t.worker.stt(PCM, "")).rejects.toThrow("Ex did not hear you: it did not accept the key.");
    expect(t.log).toEqual([]);
    error.mockRestore();
  });
});

describe("speaking", () => {
  test("the local voice keeps the chosen speed: on its own, in place of a service, and while the service rests", async () => {
    const t = setup();
    await t.worker.tts("one", "en", () => undefined, "slow").done;
    t.cloud.speak = () => Promise.reject(new SpeechError("offline"));
    await t.worker.tts("two", "en", () => undefined, "fast").done;
    await t.worker.tts("three", "en", () => undefined, "slow").done;
    expect(t.log).toEqual(["local says one slow", "local says two fast", "local says three slow"]);
  });

  test("a service that fails before its first sound: the local voice speaks and the reason is told once per language; it is tried again later", async () => {
    let tries = 0;
    const t = setup({ speak: () => (tries++, Promise.reject(new SpeechError("offline"))) });
    let heard = 0;
    const say = (text: string, lang: "en" | "uk" = "en") => t.worker.tts(text, lang, () => heard++).done;
    await say("one");
    await say("two");
    await say("три", "uk");
    expect(tries).toBe(1);
    expect(heard).toBe(3);
    expect(t.log).toEqual(["local says one", "local says two", "local says три"]);
    expect(t.events).toMatchObject([
      { ev: "warning", model: "speech:x", label: "Ex", lang: "en", fallback: "local-voice", why: "it could not be reached" },
      { ev: "warning", lang: "uk", fallback: "local-uk" },
    ]);
    t.later(CLOUD_RETRY_MS);
    t.cloud.speak = (_text, _lang, onPcm) => (onPcm(PCM), Promise.resolve());
    await say("four");
    expect(t.events.at(-1)).toEqual({ ev: "loaded", model: "speech:x" });
    expect(t.log).toHaveLength(3);
  });

  test("a language the chosen voice does not know goes to the local voice, without a warning or a pause for the others", async () => {
    const said: string[] = [];
    const t = setup({ speaks: (lang) => lang === "en", speak: (text, _lang, onPcm) => (said.push(text), onPcm(PCM), Promise.resolve()) });
    await t.worker.tts("привіт", "uk", () => undefined).done;
    await t.worker.tts("hello", "en", () => undefined).done;
    expect([t.log, said]).toEqual([["local says привіт"], ["hello"]]);
    expect(t.events.filter((e) => e.ev === "warning")).toEqual([]);
    expect([t.worker.speaksWith("uk"), t.worker.speaksWith("en")]).toStrictEqual([undefined, "speech:x"]);
  });

  test("a language without a voice of its own borrows the local one, when the service does not know it, fails or rests", async () => {
    const t = setup({ speaks: (lang) => lang !== "bg", speak: () => Promise.reject(new SpeechError("offline")) });
    for (const lang of ["bg", "ru", "ru"] as const) await t.worker.tts(lang, lang, () => undefined, undefined, "uk").done;
    expect(t.log).toEqual(["local says bg as uk", "local says ru as uk", "local says ru as uk"]);
    expect(t.events.filter((e) => e.ev === "warning")).toMatchObject([{ lang: "ru", fallback: "local-uk" }]);
  });

  test("a service speaks at the chosen speed, and a language it does not know keeps the speed in the local voice", async () => {
    const speeds: (number | undefined)[] = [];
    const t = setup({ speaks: (lang) => lang === "en", speak: (_text, _lang, onPcm, _signal, speed) => (speeds.push(speed), onPcm(PCM), Promise.resolve()) });
    for (const speed of ["slow", "normal", "fast", undefined] as const) await t.worker.tts("hello", "en", () => undefined, speed).done;
    expect(speeds).toEqual([0.85, 1, 1.2, 1]);
    await t.worker.tts("привіт", "uk", () => undefined, "slow").done;
    expect(t.log).toEqual(["local says привіт slow"]);
  });

  test("a failure after the first sound cuts the reply: no word is said twice", async () => {
    const t = setup({ speak: (_text, _lang, onPcm) => (onPcm(PCM), Promise.reject(new SpeechError("offline"))) });
    await expect(t.worker.tts("one", "en", () => undefined).done).rejects.toThrow("Ex stopped in the middle");
    expect(t.log).toEqual([]);
  });

  test("a service that answers with no sound at all counts as a failure", async () => {
    const t = setup({ speak: () => Promise.resolve() });
    await t.worker.tts("one", "en", () => undefined).done;
    expect(t.log).toEqual(["local says one"]);
  });

  test("a cancelled sentence stops the request, says nothing more and does not count as a failure", async () => {
    let stopped = false;
    const t = setup({
      speak: (_text, _lang, onPcm, signal) =>
        new Promise((_res, rej) => signal?.addEventListener("abort", () => {
          stopped = true;
          onPcm(PCM);
          rej(new SpeechError("offline"));
        })),
    });
    let heard = 0;
    const stream = t.worker.tts("one", "en", () => heard++);
    stream.cancel();
    await stream.done;
    expect([stopped, heard, t.log, t.events]).toEqual([true, 0, [], []]);
  });
});
