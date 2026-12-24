import { existsSync } from "node:fs";
import { join } from "node:path";
import { background } from "@agentic/kernel";
import { SpokenLang } from "@agentic/voice-wire";
import { ProcessVoiceWorker, type LoadConfig } from "../../apps/daemon/domains/voice/worker-host.js";
import { Brain } from "./brain.js";
import { LAB_DIR, prepare } from "./files.js";

const BEST: Partial<Record<SpokenLang, string>> = { en: "kokoro-en", uk: "holos-uk" };

const TRAINED = "parakeet-engine-1";

export const say = (what: string) => console.log(`[live] ${what}`);

export async function startModels(port: number, list: string | undefined) {
  const languages = SpokenLang.array().min(1).parse((list ?? "en,uk,pl,ru").split(","));
  const voices: LoadConfig = {
    stt: process.env["LIVE_STT"] ?? (existsSync(join(LAB_DIR, TRAINED, "model.safetensors")) ? TRAINED : "parakeet-tdt-0.6b-v3"),
    tts: Object.fromEntries(languages.map((l) => [l, process.env[`LIVE_VOICE_${l.toUpperCase()}`] ?? BEST[l] ?? "macos-say"])),
    added: languages,
  };
  say(`Listening with ${voices.stt}`);
  const files = await prepare(say);
  say("Starting Gemma");
  const model = Bun.spawn(
    [files.program, "-m", files.model, "--mmproj", files.ears, "--host", "127.0.0.1", "--port", String(port), "-c", "16384", "-np", "2", "-ngl", "99", "--no-webui"],
    { stdin: "ignore", stdout: "ignore", stderr: process.env["LIVE_DEBUG"] ? "inherit" : "ignore" },
  );
  const worker = new ProcessVoiceWorker(process.env["LIVE_WORKER"]?.split(" "));
  const stop = (code: number): never => {
    model.kill();
    background(worker.dispose("the experiment ended"), "live");
    process.exit(code);
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  const base = `http://127.0.0.1:${port}`;
  const awake = async (): Promise<void> => {
    for (;;) {
      if (model.exitCode !== null) throw new Error("Gemma did not start. Run again with LIVE_DEBUG=1 to see why.");
      if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) return;
      await Bun.sleep(300);
    }
  };
  const ready = Promise.all([awake(), worker.ensureLoaded(voices)]);
  ready.then(
    () => say("Ready"),
    (err: unknown) => {
      say(err instanceof Error ? err.message : String(err));
      stop(1);
    },
  );
  return { ready, stop, worker, voices, languages, brain: new Brain(base) };
}
