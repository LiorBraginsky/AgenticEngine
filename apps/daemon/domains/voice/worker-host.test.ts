import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { ProcessVoiceWorker, VoiceWorkerError, resolveWorkerScript, type WorkerEvent } from "./worker-host.js";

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

  test("talks to the real worker in --fake mode: load once, vad, turn, stt, streamed tts", async () => {
    const w = spawn(["python3", FAKE_WORKER, "--fake"]);
    const events: WorkerEvent[] = [];
    w.onEvent((e) => events.push(e));
    await Promise.all([w.ensureLoaded(CFG), w.ensureLoaded(CFG)]);
    await w.ensureLoaded(CFG); // already loaded: no second load request
    const loading = events.filter((e) => e.ev === "loading").map((e) => (e as { model: string }).model);
    expect(loading).toContain("parakeet-tdt-0.6b-v3-uk");
    expect(new Set(loading).size).toBe(loading.length);

    const loud = new Int16Array(1024 + 100).fill(5000);
    expect(await w.vad(loud)).toEqual([0.9, 0.9]); // 100 samples kept by the worker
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

  test("a degraded load (a voice fell back to say) is asked again next time; a full load is not", async () => {
    // A stand-in worker: every load reports one "loading" event; the first two are degraded.
    const script = [
      "import json, sys",
      "n = 0",
      "for line in sys.stdin:",
      "    m = json.loads(line)",
      "    if m.get('op') == 'load':",
      "        n += 1",
      "        print(json.dumps({'ev': 'loading', 'model': 'try-%d' % n}), flush=True)",
      "        print(json.dumps({'id': m['id'], 'ok': True, **({'degraded': True} if n <= 2 else {})}), flush=True)",
    ].join("\n");
    let t = 0;
    const w = new ProcessVoiceWorker(["python3", "-c", script], { degradedRetryMs: 1000, now: () => t });
    workers.push(w);
    const tries: string[] = [];
    w.onEvent((e) => { if (e.ev === "loading") tries.push(e.model); });
    await w.ensureLoaded(CFG); // degraded
    await w.ensureLoaded(CFG); // within the cooldown: not sent
    expect(tries).toEqual(["try-1"]);
    t = 1000;
    await w.ensureLoaded(CFG); // degraded again
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "macos-say" } }); // other voices: at once, full
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "macos-say" } }); // remembered: not sent
    expect(tries).toEqual(["try-1", "try-2", "try-3"]);
  });

  test("going back to a fully loaded set after a degraded one loads it again", async () => {
    // Stand-in worker: a load whose en voice is "bad" is degraded, any other load is full.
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
    await w.ensureLoaded({ ...CFG, tts: { ...CFG.tts, en: "bad" } }); // the worker holds CFG now: sent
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
    await w.vad(new Int16Array(512)); // a later round trip: any stray chunk would have arrived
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
      // The log says the worker died by itself and how (its models reload on the next session).
      lines = logged.mock.calls.map((c) => c.join(" "));
      logged.mockRestore();
    }
    expect(lines).toContain("[voice] worker exited on its own (code 3, signal none)");
    expect(err).toBeInstanceOf(VoiceWorkerError);
    expect((err as VoiceWorkerError).code).toBe("worker_crashed");
    expect(w.exited).toBe(true);
    expect(events).toContainEqual({ ev: "exited" });
    // a dead worker refuses new work right away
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

// Packaged app: the compiled daemon has no source tree, so the shell points it at the bundled
// voice_worker.py with AGENTIC_VOICE_WORKER_SCRIPT.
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
  // Run in a child process: an unhandled rejection there ends the process, the way it would end
  // the daemon. The worker never reads its stdin and exits, so the queued write fails with EPIPE.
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
    // The failed write is logged, by its error code only: no request content (4660 is "NBI" in base64).
    expect(err).toContain("[voice] a request could not reach the worker (EPIPE)");
    expect(err).not.toContain("NBI");
    expect(err).not.toContain("syscall");
  }, 20_000);
});
