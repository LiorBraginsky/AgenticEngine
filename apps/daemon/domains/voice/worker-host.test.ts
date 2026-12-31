import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { VOICE_MODELS, VOICE_PRINTS } from "@agentic/contracts";
import { loadLangStats } from "./text.js";
import { ProcessVoiceWorker, VoiceWorkerError, WORKER_TIMEOUTS_MS, repairCommandFor, resolveWorkerScript, type LoadConfig, type WorkerEvent } from "./worker-host.js";

const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const CFG = { stt: "parakeet-tdt-0.6b-v3-uk", tts: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } };

const workers: ProcessVoiceWorker[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.dispose()));
});

function spawn(cmd: string[]): ProcessVoiceWorker {
  const w = new ProcessVoiceWorker(cmd);
  workers.push(w);
  return w;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("ProcessVoiceWorker", () => {
  test("a missing executable is a typed worker_unavailable error, with the uv install hint for uv", () => {
    expect(() => new ProcessVoiceWorker(["definitely-not-a-real-binary-7f3a"])).toThrow(VoiceWorkerError);
    let err: unknown;
    try {
      workers.push(new ProcessVoiceWorker(["uv", "run", "--script", FAKE_WORKER], { path: "/nonexistent-dir" }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(VoiceWorkerError);
    expect((err as VoiceWorkerError).code).toBe("worker_unavailable");
    expect((err as VoiceWorkerError).message).toContain("brew install uv");
  });

  test("a worker whose models the daemon downloads never goes to the model hub; one that fetches its own still can", async () => {
    const script = "import json, os; print(json.dumps({'ev': 'fatal', 'message': str(os.environ.get('HF_HUB_OFFLINE'))}), flush=True)";
    const told = (opts: { absent?: () => string[] }): Promise<string> =>
      new Promise((done) => {
        const w = new ProcessVoiceWorker(["python3", "-c", `${script}\nimport sys; sys.stdin.read()`], opts);
        workers.push(w);
        w.onEvent((e) => e.ev === "fatal" && done(e.message));
      });
    expect(await told({ absent: () => [] })).toBe("1");
    expect(await told({})).toBe("None");
  });

  test("a language with its own listening model is heard a second time by that model; captions and other languages are not", async () => {
    const gone = new Set<string>();
    const w = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"], { absent: (ids) => ids.filter((id) => gone.has(id)) });
    workers.push(w);
    const cfg = { ...CFG, listen: { en: "whisper-large-v3-turbo" } };
    const pcm = new Int16Array(160);
    await w.ensureLoaded(cfg);
    expect(await w.stt(pcm, "uk")).toEqual({ text: "whisper-large-v3-turbo heard 160 samples", lang: "en" });
    expect(await w.stt(pcm, "uk", { caption: true })).toEqual({ text: "fake transcript 160 samples", lang: "en" });
    expect(await w.stt(pcm, "uk", { caption: true, lang: "uk" })).toEqual({ text: "fake transcript 160 samples", lang: "uk" });

    await w.ensureLoaded({ ...CFG, listen: { uk: "whisper-large-v3-turbo" } });
    expect((await w.stt(pcm, "uk")).text).toBe("fake transcript 160 samples");

    gone.add("whisper-large-v3-turbo");
    await w.ensureLoaded(cfg);
    expect((await w.stt(pcm, "uk")).text).toBe("fake transcript 160 samples");
  });

  test("only a caption is marked as one for the worker, so it is the caption that gives way to a phrase", async () => {
    const script = [
      "import sys, json",
      "for line in sys.stdin:",
      "  m = json.loads(line)",
      "  print(json.dumps({'id': m['id'], 'text': str(m.get('caption')), 'lang': 'en'}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    expect((await w.stt(new Int16Array(160), "", { caption: true })).text).toBe("True");
    expect((await w.stt(new Int16Array(160), "")).text).toBe("None");
  });

  test("the worker is told which languages were offered and its word on a language that is not added comes back; captions do neither", async () => {
    const script = [
      "import sys, json",
      "for line in sys.stdin:",
      "  m = json.loads(line)",
      "  print(json.dumps({'id': m['id'], 'text': str(m.get('offered')), 'lang': 'en', 'foreign': m['prior']}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    const pcm = new Int16Array(160);
    expect(await w.stt(pcm, "ru", { offered: ["pl", "de"] })).toEqual({ text: "['pl', 'de']", lang: "en", foreign: "ru" });
    expect((await w.stt(pcm, "ru", { offered: [] })).text).toBe("None");
    expect((await w.stt(pcm, "ru", { caption: true, offered: ["pl"] })).text).toBe("None");
    expect(await w.stt(pcm, "not a language")).toEqual({ text: "None", lang: "en" });
  });

  test("an ear that names no language: the words of a phrase tell one that is not added, a caption's words never do", async () => {
    const script = [
      "import sys, json",
      "for line in sys.stdin:",
      "  m = json.loads(line)",
      "  text = 'Какая завтра будет погода в городе?' if m.get('prior') == 'ru' else 'Мені надо подивитися, що там на работе получилось.'",
      "  print(json.dumps({'id': m['id'], 'ok': True} if m['op'] == 'load' else {'id': m['id'], 'text': text, 'lang': ''}), flush=True)",
    ].join("\n");
    await loadLangStats();
    const w = spawn(["python3", "-c", script]);
    const pcm = new Int16Array(160);
    await w.ensureLoaded({ ...CFG, added: ["en", "uk"] });
    expect((await w.stt(pcm, "ru")).foreign).toBe("ru");
    expect((await w.stt(pcm, "uk")).foreign).toBeUndefined();
    expect((await w.stt(pcm, "ru", { caption: true })).foreign).toBeUndefined();
    await w.ensureLoaded({ ...CFG, added: ["en", "uk", "ru"] });
    expect((await w.stt(pcm, "ru")).foreign).toBeUndefined();
  });

  test("while a cloud service listens, no local listening model is loaded or needed; it loads when the choice goes back", async () => {
    const gone = new Set([CFG.stt]);
    const w = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"], { absent: (ids) => ids.filter((id) => gone.has(id)) });
    workers.push(w);
    const loaded: string[] = [];
    w.onEvent((e) => e.ev === "loaded" && loaded.push(e.model));
    await w.ensureLoaded({ ...CFG, cloudHears: true });
    expect(loaded).toContain("holos-uk");
    expect(loaded).not.toContain(CFG.stt);
    await expect(w.ensureLoaded(CFG)).rejects.toThrow("not downloaded");
    gone.clear();
    await w.ensureLoaded(CFG);
    expect(loaded).toContain(CFG.stt);
  });

  test("when the second listening fails, what the first model heard stays", async () => {
    const w = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"]);
    workers.push(w);
    await expect(w.ensureLoaded({ ...CFG, listen: { en: "no-such-model" } })).rejects.toThrow("listen");
    expect((await w.stt(new Int16Array(160), "")).text).toBe("fake transcript 160 samples");
  });

  test("the worker knows every voice of the catalogue, in every language the catalogue gives it", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    for (const m of VOICE_MODELS.filter((v) => v.stage === "tts")) {
      await w.ensureLoaded({ stt: CFG.stt, tts: Object.fromEntries(m.languages.map((l) => [l, m.id])) });
    }
  });

  test("without a choice the worker speaks with the voice the catalogue calls the default", async () => {
    const script = await Bun.file(FAKE_WORKER).text();
    const own = [...script.matchAll(/^ {4}VOICE = "([\w-]+)"$/gm)].map((m) => m[1]!);
    expect(own).toEqual(VOICE_MODELS.flatMap((m) => m.defaultVoice ?? []));
  });

  test("the worker opens exactly the voice print file that the daemon downloads", async () => {
    const script = await Bun.file(FAKE_WORKER).text();
    const own = /"campplus-voxceleb": ModelSpec\(([\s\S]*?)\n {4}\),/.exec(script)?.[1] ?? "";
    const { repo, revision, include } = VOICE_PRINTS.source;
    expect([...own.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)).toEqual(["helper", repo, ...include!, revision!]);
  });

  test("a model whose files are gone is never fetched by the worker: no listening model is an error, a missing voice is the system one until it is back", async () => {
    const gone = new Set(["kokoro-en"]);
    const w = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"], { absent: (ids) => ids.filter((id) => gone.has(id)) });
    workers.push(w);
    const events: WorkerEvent[] = [];
    w.onEvent((e) => events.push(e));
    const models = (ev: "loading" | "loaded"): string[] => events.flatMap((e) => (e.ev === ev ? [e.model] : []));

    await w.ensureLoaded(CFG);
    expect(models("loading")).toContain("macos-say");
    expect(models("loading")).not.toContain("kokoro-en");
    expect(events).toContainEqual(expect.objectContaining({ ev: "warning", model: "kokoro-en", lang: "en", fallback: "macos-say", why: "not downloaded" }));

    gone.clear();
    await w.ensureLoaded(CFG);
    expect(models("loaded")).toContain("kokoro-en");

    for (const id of [CFG.stt, "silero-vad"]) {
      gone.clear();
      gone.add(id);
      const err = await w.ensureLoaded(CFG).catch((e: unknown) => e);
      expect((err as VoiceWorkerError).code).toBe("model_missing");
      expect((err as VoiceWorkerError).message).toEndWith("download it in Settings → Voice and language");
    }
  });

  test("without the voice print model voice starts as before and no print is made; once its file is here the next load takes it", async () => {
    const gone = new Set([VOICE_PRINTS.id]);
    const w = new ProcessVoiceWorker(["python3", FAKE_WORKER, "--fake"], { absent: (ids) => ids.filter((id) => gone.has(id)) });
    workers.push(w);
    const events: WorkerEvent[] = [];
    w.onEvent((e) => events.push(e));
    const phrase = new Int16Array(40_000).fill(3000, 0, 20_000).fill(-3000, 20_000);

    await w.ensureLoaded(CFG);
    expect(await w.voices(phrase)).toEqual([]);
    expect((await w.stt(phrase, "")).text).toBe("fake transcript 40000 samples");

    gone.clear();
    await w.ensureLoaded(CFG);
    expect(await w.voices(phrase)).toEqual([Float32Array.of(1, 0), Float32Array.of(0, 1), Float32Array.of(0, 1)]);
    expect(await w.voices(phrase.subarray(0, 15_999))).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(VOICE_PRINTS.id);
    expect(events.filter((e) => e.ev === "warning")).toEqual([]);
  });

  test("prints that do not come in time, or a worker that is gone, are no prints and no error", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const w = spawn(["python3", "-c", "import sys\nfor line in sys.stdin: pass"]);
    jest.useFakeTimers();
    try {
      const late = w.voices(new Int16Array(16_000));
      jest.advanceTimersByTime(WORKER_TIMEOUTS_MS.voices);
      expect(await late).toEqual([]);
      expect(error.mock.calls.flat().join()).toContain("worker_timeout");
    } finally {
      jest.useRealTimers();
      error.mockRestore();
    }
    await w.dispose();
    expect(await w.voices(new Int16Array(16_000))).toEqual([]);
  });

  test("talks to the real worker in --fake mode: load once, vad, turn, stt, streamed tts", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    const events: WorkerEvent[] = [];
    w.onEvent((e) => events.push(e));
    await Promise.all([w.ensureLoaded(CFG), w.ensureLoaded(CFG)]);
    await w.ensureLoaded(CFG);
    const loading = events.filter((e) => e.ev === "loading").map((e) => (e as { model: string }).model);
    expect(loading).toContain("parakeet-tdt-0.6b-v3-uk");
    expect(new Set(loading).size).toBe(loading.length);

    const loud = new Int16Array(1024 + 100).fill(5000);
    expect(await w.vad(loud)).toEqual([0.9, 0.9]);
    await w.vadReset();
    expect(await w.vad(new Int16Array(512))).toEqual([0.05]);
    expect(await w.turn(loud)).toBeGreaterThanOrEqual(0.9);
    const stt = await w.stt(loud, "uk");
    expect(stt.text.length).toBeGreaterThan(0);

    let samples = 0;
    const s = w.tts("Hello there.", "en", (pcm) => (samples += pcm.length));
    await s.done;
    expect(samples).toBeGreaterThan(0);
  });

  test("only the voice of the expected language is loaded ahead; another one loads once, when it has to speak", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    const loaded: string[] = [];
    w.onEvent((e) => e.ev === "loaded" && loaded.push(e.model));
    const cfg: LoadConfig = { ...CFG, speakFirst: ["uk"] };
    await w.ensureLoaded(cfg);
    expect(loaded).toEqual(["silero-vad", "smart-turn-v3", CFG.stt, "holos-uk"]);

    let samples = 0;
    await w.tts("Hello there.", "en", (pcm) => (samples += pcm.length)).done;
    expect(samples).toBeGreaterThan(0);
    w.warm("en");
    await w.tts("Again.", "en", () => undefined).done;
    expect(loaded.slice(4)).toEqual(["kokoro-en"]);

    await w.tts("Guten Tag.", "de", () => undefined, undefined, "ru").done;
    expect(loaded.slice(5)).toEqual(["qwen3-tts-ru"]);
  });

  test("a voice changed while the one before it still loads is the one that speaks, with its speaker", async () => {
    const script = [
      "import json, sys",
      "now = {}",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    if m['op'] == 'load':",
      "        now.update({l: v + ' ' + m['speakers'].get(v, '') for l, v in m['tts'].items()})",
      "    else:",
      "        print(json.dumps({'ev': 'loading', 'model': now[m['lang']]}), flush=True)",
      "    print(json.dumps({'id': m['id'], 'ok': True, 'done': True}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    const spoke: string[] = [];
    w.onEvent((e) => e.ev === "loading" && spoke.push(e.model));
    const say = (): Promise<void> => w.tts("Hello.", "en", () => undefined).done;
    await w.ensureLoaded({ ...CFG, speakFirst: ["uk"] });
    w.warm("en");
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "pokka" }, speakFirst: ["uk"] });
    await say();
    w.warm("en");
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "pokka" }, speakers: { pokka: "pl" }, speakFirst: ["uk"] });
    await say();
    expect(spoke).toEqual(["pokka ", "pokka pl"]);
  });

  test("after a change of voices a language speaks with its new one, also when it shared the old one, and the talk's voice that cannot speak it is replaced", async () => {
    const script = [
      "import json, sys",
      "now = {}",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    if m['op'] == 'load':",
      "        now = {l: v + ' ' + m['speakers'].get(v, '') for l, v in m['tts'].items()}",
      "    else:",
      "        print(json.dumps({'ev': 'loading', 'model': m['lang'] + ' ' + str(now.get(m['lang']))}), flush=True)",
      "    print(json.dumps({'id': m['id'], 'ok': True, 'done': True}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    const spoke: string[] = [];
    w.onEvent((e) => e.ev === "loading" && spoke.push(e.model));
    const base: LoadConfig = { ...CFG, tts: { uk: "pokka", en: "pokka", pl: "macos-say" }, speakers: {}, speakFirst: ["uk"] };
    await w.ensureLoaded(base);
    await w.ensureLoaded({ ...base, tts: { ...base.tts, uk: "holos-uk" }, speakers: { pokka: "pl" } });
    await w.tts("Hello.", "en", () => undefined).done;
    await w.ensureLoaded({ ...base, tts: { ...base.tts, en: "kokoro-en" } });
    await w.tts("Hello.", "en", () => undefined).done;
    await w.tts("Dzień dobry.", "pl", () => undefined, undefined, "en").done;
    expect(spoke).toEqual(["en pokka pl", "en kokoro-en ", "pl macos-say "]);
  });

  test("speech cancelled while its voice still loads ends at once and never sounds; a voice that falls back on the way is asked again later", async () => {
    const script = [
      "import json, sys",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    print(json.dumps({'ev': 'loading', 'model': m['op'] + ' ' + ' '.join(m.get('tts', {}))}), flush=True)",
      "    if m['op'] == 'load':",
      "        print(json.dumps({'id': m['id'], 'ok': True, **({'degraded': True} if 'en' in m['tts'] else {})}), flush=True)",
      "    else:",
      "        print(json.dumps({'id': m['id'], 'done': True}), flush=True)",
    ].join("\n");
    let t = 0;
    const w = new ProcessVoiceWorker(["python3", "-c", script], { degradedRetryMs: 1000, now: () => t });
    workers.push(w);
    const asked: string[] = [];
    w.onEvent((e) => e.ev === "loading" && asked.push(e.model));
    const cfg: LoadConfig = { ...CFG, speakFirst: ["uk"] };
    await w.ensureLoaded(cfg);
    const s = w.tts("Hello.", "en", () => undefined);
    s.cancel();
    await s.done;
    await w.tts("Hello.", "en", () => undefined).done;
    expect(asked).toEqual(["load uk", "load uk en", "tts "]);
    await w.ensureLoaded(cfg);
    expect(asked).toHaveLength(3);
    t = 1000;
    await w.ensureLoaded(cfg);
    expect(asked.at(-1)).toBe("load uk en");
  });

  test("another voice of the same model is a new load that names it; the same one is not", async () => {
    const script = [
      "import json, sys",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    print(json.dumps({'ev': 'loading', 'model': json.dumps(m.get('speakers'))}), flush=True)",
      "    print(json.dumps({'id': m['id'], 'ok': True}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    const asked: string[] = [];
    w.onEvent((e) => {
      if (e.ev === "loading") asked.push(e.model);
    });
    for (const voice of ["uk", "uk", "pl"]) await w.ensureLoaded({ stt: CFG.stt, tts: { uk: "pokka" }, speakers: { pokka: voice } });
    expect(asked).toEqual(['{"pokka": "uk"}', '{"pokka": "pl"}']);
  });

  test("a degraded load (a voice fell back to say) is asked again next time; a full load is not", async () => {
    const script = [
      "import json, sys",
      "n = 0",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    if m.get('op') == 'load':",
      "        n += 1",
      "        print(json.dumps({'ev': 'loading', 'model': 'try-%d' % n}), flush=True)",
      "        print(json.dumps({'ev': 'loaded', 'model': m['tts']['en']}), flush=True)",
      "        print(json.dumps({'id': m['id'], 'ok': True, **({'degraded': True} if n <= 2 else {})}), flush=True)",
    ].join("\n");
    let t = 0;
    const w = new ProcessVoiceWorker(["python3", "-c", script], { degradedRetryMs: 1000, now: () => t });
    workers.push(w);
    const tries: string[] = [];
    let english = "";
    w.onEvent((e) => {
      if (e.ev === "loading") tries.push(e.model);
      if (e.ev === "loaded") english = e.model;
    });
    await w.ensureLoaded(CFG);
    await w.ensureLoaded(CFG);
    expect(tries).toEqual(["try-1"]);
    t = 1000;
    await w.ensureLoaded(CFG);
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "macos-say" } });
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "macos-say" } });
    expect(tries).toEqual(["try-1", "try-2", "try-3"]);
    const say = { ...CFG, tts: { ...CFG.tts, en: "macos-say" } };
    await w.ensureLoaded(say, { again: () => say });
    expect(tries).toEqual(["try-1", "try-2", "try-3", "try-4"]);
    let chosen: LoadConfig = CFG;
    const running = w.ensureLoaded(CFG);
    const again = w.ensureLoaded(CFG, { again: () => chosen });
    chosen = say;
    await Promise.all([running, w.ensureLoaded(CFG), again]);
    expect(english).toBe("macos-say");
    expect(tries).toEqual(["try-1", "try-2", "try-3", "try-4", "try-5", "try-6"]);
  });

  test("going back to a fully loaded set after a degraded one loads it again", async () => {
    const script = [
      "import json, sys",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    if m.get('op') == 'load':",
      "        en = m['tts']['en']",
      "        print(json.dumps({'ev': 'loading', 'model': en}), flush=True)",
      "        print(json.dumps({'id': m['id'], 'ok': True, **({'degraded': True} if en == 'bad' else {})}), flush=True)",
    ].join("\n");
    const w = spawn(["python3", "-c", script]);
    const tries: string[] = [];
    w.onEvent((e) => { if (e.ev === "loading") tries.push(e.model); });
    await w.ensureLoaded(CFG);
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "bad" } });
    await w.ensureLoaded(CFG);
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "bad" } });
    expect(tries).toEqual(["kokoro-en", "bad", "kokoro-en", "bad"]);
  });

  test("cancel resolves a running tts at once and later chunks are dropped", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    await w.ensureLoaded(CFG);
    let chunks = 0;
    const s = w.tts("x".repeat(4000), "en", () => {
      chunks++;
      if (chunks === 1) s.cancel();
    });
    await s.done;
    const after = chunks;
    await w.vad(new Int16Array(512));
    expect(chunks).toBe(after);
  });

  test("junk stdout lines are ignored; process exit rejects pending requests with worker_crashed", async () => {
    const script = [
      "import sys",
      "print('not json', flush=True)",
      "print('{\"no\":\"id\"}', flush=True)",
      "sys.stdin.readline()",
      "sys.exit(3)",
    ].join("\n");
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    const w = spawn(["python3", "-c", script]);
    const events: WorkerEvent[] = [];
    w.onEvent((e) => events.push(e));
    let lines: string[];
    let err: unknown;
    try {
      err = await w.vad(new Int16Array(512)).then(
        () => undefined,
        (e: unknown) => e,
      );
    } finally {
      lines = logged.mock.calls.map((c) => c.join(" "));
      logged.mockRestore();
    }
    expect(lines).toContain("[voice] worker exited on its own (code 3, signal none)");
    expect(err).toBeInstanceOf(VoiceWorkerError);
    expect((err as VoiceWorkerError).code).toBe("worker_crashed");
    expect(w.exited).toBe(true);
    expect(events).toContainEqual({ ev: "exited" });
    const again = await w.turn(new Int16Array(512)).catch((e: unknown) => e);
    expect((again as VoiceWorkerError).code).toBe("worker_crashed");
  });

  test("junk on stdout is not logged and the replies after it are still read", async () => {
    const script = [
      "import json, sys",
      "print('heard: private words', flush=True)",
      "print(json.dumps({'note': 'private words'}), flush=True)",
      "for line in sys.stdin:",
      "    print(json.dumps({'id': json.loads(line)['id'], 'probs': [0.5]}), flush=True)",
    ].join("\n");
    const spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation(() => undefined));
    try {
      const w = spawn(["python3", "-c", script]);
      expect(await w.vad(new Int16Array(512))).toEqual([0.5]);
      expect(Bun.inspect(spies.map((s) => s.mock.calls))).not.toContain("private words");
      await w.dispose();
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  test("dispose kills the process", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    const pid = w.pid!;
    expect(pidAlive(pid)).toBe(true);
    const pending = w.stt(new Int16Array(512), "").catch((e: unknown) => e);
    const logged = spyOn(console, "error").mockImplementation(() => undefined);
    let lines: string[];
    try {
      await w.dispose("no voice session for 600 s");
    } finally {
      lines = logged.mock.calls.map((c) => c.join(" "));
      logged.mockRestore();
    }
    expect(lines).toContain("[voice] worker stopped by the daemon: no voice session for 600 s");
    expect(pidAlive(pid)).toBe(false);
    expect(w.pid).toBeUndefined();
    const err = await pending;
    expect(["worker_stopped", "worker_crashed"]).toContain((err as VoiceWorkerError).code);
  });
});

describe("resolveWorkerScript", () => {
  test("AGENTIC_VOICE_WORKER_SCRIPT wins", () => {
    expect(resolveWorkerScript({ AGENTIC_VOICE_WORKER_SCRIPT: "/App/Contents/Resources/voice-worker/voice_worker.py" }, "/x")).toBe(
      "/App/Contents/Resources/voice-worker/voice_worker.py",
    );
  });
  test("falls back to the repo's packages/voice-worker next to the daemon source", () => {
    expect(resolveWorkerScript({}, "/repo/apps/daemon/domains/voice")).toBe("/repo/packages/voice-worker/voice_worker.py");
    expect(resolveWorkerScript({ AGENTIC_VOICE_WORKER_SCRIPT: "" }, "/repo/apps/daemon/domains/voice")).toBe(
      "/repo/packages/voice-worker/voice_worker.py",
    );
  });
});

describe("a worker that dies while a request is still in the pipe", () => {
  test("rejects the request and leaves the process running", async () => {
    const host = resolve(import.meta.dir, "worker-host.ts");
    const code = [
      `const { ProcessVoiceWorker } = await import(${JSON.stringify(host)});`,
      `const w = new ProcessVoiceWorker(["sh", "-c", "sleep 0.3"]);`,
      `const r = await w.vad(new Int16Array(2_000_000).fill(4660)).then(() => "resolved", (e) => "rejected: " + e.message);`,
      `console.log("vad " + r);`,
    ].join("\n");
    const child = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
    const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(out).toContain("vad rejected: voice worker");
    expect(exit).toBe(0);
    expect(err).toContain("[voice] a request could not reach the worker (EPIPE)");
    expect(err).not.toContain("NBI");
    expect(err).not.toContain("syscall");
  }, 20_000);
});

describe("a worker whose libraries could not be installed", () => {
  const REPAIRED = ["python3", FAKE_WORKER, "--fake"];

  test("uv is asked to check its cached libraries again; other commands have no repair", () => {
    expect(repairCommandFor(["uv", "run", "--script", "w.py"])).toEqual(["uv", "run", "--refresh", "--script", "w.py"]);
    expect(repairCommandFor(["python3", "w.py"])).toBeUndefined();
  });

  test("starts once more with the repair command, and the first load still succeeds", async () => {
    const w = new ProcessVoiceWorker(["sh", "-c", "read line; exit 2"], { repairCommand: REPAIRED });
    workers.push(w);
    const events: string[] = [];
    w.onEvent((e) => events.push(e.ev));
    await w.ensureLoaded(CFG);
    expect(await w.vad(new Int16Array(512))).toEqual([0.05]);
    expect(events).toContain("ready");
    expect(events).not.toContain("exited");
  });

  test("gives up when the repair fails too", async () => {
    const w = new ProcessVoiceWorker(["sh", "-c", "read line; exit 2"], { repairCommand: ["sh", "-c", "read line; exit 3"] });
    workers.push(w);
    await expect(w.ensureLoaded(CFG)).rejects.toThrow("voice worker exited (code 3)");
    expect(w.exited).toBe(true);
  });

  test("is not started again after it was ready, or after it was stopped", async () => {
    const ready = new ProcessVoiceWorker(["sh", "-c", `echo '{"ev":"ready"}'; read line; exit 2`], { repairCommand: REPAIRED });
    const stopped = new ProcessVoiceWorker(["sh", "-c", "read line; exit 2"], { repairCommand: REPAIRED });
    workers.push(ready, stopped);
    await new Promise<void>((done) => void ready.onEvent((e) => e.ev === "ready" && done()));
    await expect(ready.ensureLoaded(CFG)).rejects.toThrow("voice worker exited (code 2)");
    await stopped.dispose();
    expect(stopped.exited).toBe(true);
  });
});
