/**
 * A direct client of the voice worker (packages/voice-worker/voice_worker.py) for the live suite:
 * the same process, models and JSON-lines protocol the daemon uses, without the daemon. The live
 * suite uses it after the Engine has stopped (never two Parakeets in memory at once) to check that
 * what the Engine said can be understood again: TTS audio → STT → compare with the words.
 */
import { REPO_ROOT } from "../harness.js";
import { join } from "node:path";

const SCRIPT = join(REPO_ROOT, "packages/voice-worker/voice_worker.py");

type Reply = Record<string, unknown>;

export class VoiceWorker {
  private buf = "";
  private nextId = 1;
  private readonly waiting = new Map<string, (r: Reply) => void>();
  private readonly streams = new Map<string, Buffer[]>();
  readonly warnings: string[] = [];
  readonly events: Reply[] = [];
  private readyResolve!: () => void;
  private readonly ready = new Promise<void>((r) => { this.readyResolve = r; });
  stderr = "";

  private constructor(private readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">) {}

  /** `env` is added to the parent's environment (e.g. HF_HUB_OFFLINE=1: never download). */
  static async start(env: Record<string, string> = {}, command?: string[]): Promise<VoiceWorker> {
    const cmd = command ?? ["uv", "run", "--script", SCRIPT];
    const proc = Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe", cwd: REPO_ROOT, env: { ...process.env, ...env } });
    const w = new VoiceWorker(proc);
    void w.read();
    void (async () => { const dec = new TextDecoder(); for await (const c of proc.stderr) w.stderr += dec.decode(c, { stream: true }); })();
    const exited = proc.exited.then((code) => { throw new Error(`voice worker exited (${code}):\n${w.stderr.slice(-2000)}`); });
    try {
      await Promise.race([w.ready, exited, timeout(300_000, "the voice worker to start")]);
    } catch (err) {
      // Never leave a multi-GB worker behind.
      proc.kill("SIGKILL");
      await proc.exited;
      throw err;
    }
    return w;
  }

  private async read(): Promise<void> {
    const dec = new TextDecoder();
    for await (const chunk of this.proc.stdout) {
      this.buf += dec.decode(chunk, { stream: true }); // a Cyrillic char may straddle two chunks
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        let m: Reply;
        try { m = JSON.parse(line) as Reply; } catch { continue; }
        if (typeof m.ev === "string") {
          this.events.push(m);
          if (m.ev === "ready") this.readyResolve();
          if (m.ev === "warning" && typeof m.message === "string") this.warnings.push(m.message);
          continue;
        }
        const id = String(m.id ?? "");
        if (typeof m.pcm === "string") {
          this.streams.get(id)?.push(Buffer.from(m.pcm, "base64"));
          continue;
        }
        const w = this.waiting.get(id);
        if (w) { this.waiting.delete(id); w(m); }
      }
    }
  }

  private request(op: Record<string, unknown>, ms: number): Promise<Reply> {
    const id = String(this.nextId++);
    const p = new Promise<Reply>((resolve) => this.waiting.set(id, resolve));
    this.proc.stdin.write(`${JSON.stringify({ ...op, id })}\n`);
    this.proc.stdin.flush();
    return Promise.race([p, timeout(ms, `worker ${String(op.op)}`)]).then((r) => {
      if (typeof r.error === "string") throw new Error(`worker ${String(op.op)}: ${r.error}`);
      return r;
    });
  }

  /** Loads the models; `degraded` means a voice fell back to macOS say (see `warnings`). */
  async load(stt: string, tts: Record<"uk" | "en" | "ru", string>): Promise<{ degraded: boolean }> {
    const r = await this.request({ op: "load", stt, tts }, 600_000);
    return { degraded: r.degraded === true };
  }

  async stt(pcm16k: Int16Array, prior: "" | "uk" | "en" | "ru" = ""): Promise<{ text: string; lang: string }> {
    const r = await this.request({ op: "stt", pcm: b64(pcm16k), prior }, 120_000);
    return { text: String(r.text ?? ""), lang: String(r.lang ?? "") };
  }

  /** Speech for `text` as PCM16 mono 24 kHz. */
  async tts(text: string, lang: "uk" | "en" | "ru"): Promise<Int16Array> {
    const id = String(this.nextId++);
    this.streams.set(id, []);
    const p = new Promise<Reply>((resolve) => this.waiting.set(id, resolve));
    this.proc.stdin.write(`${JSON.stringify({ op: "tts", id, text, lang })}\n`);
    this.proc.stdin.flush();
    const r = await Promise.race([p, timeout(180_000, "worker tts")]);
    if (typeof r.error === "string") throw new Error(`worker tts: ${r.error}`);
    const all = Buffer.concat(this.streams.get(id) ?? []);
    this.streams.delete(id);
    // A voice that did not load answers done with no audio (the error comes after it).
    if (all.byteLength === 0) throw new Error(`worker tts: no audio for ${lang} (${this.warnings.at(-1) ?? "the voice did not load"})`);
    return new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.byteLength & ~1)));
  }

  async stop(): Promise<void> {
    try { this.proc.stdin.end(); } catch { /* already closed */ }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = await Promise.race([this.proc.exited.then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 10_000); })]);
    clearTimeout(timer);
    if (!gone) { this.proc.kill("SIGKILL"); await this.proc.exited; }
  }
}

function b64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
}

function timeout(ms: number, what: string): Promise<never> {
  return new Promise((_, reject) => { const t = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms); (t as { unref?: () => void }).unref?.(); });
}
