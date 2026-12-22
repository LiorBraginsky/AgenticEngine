/**
 * Voice worker host (spec voice-in-app-v1, "Wire: daemon ↔ worker").
 *
 * The worker is the ears and mouth: Silero VAD, Smart Turn, STT and TTS in a Python process that
 * speaks one JSON object per line over stdin/stdout. This file owns that process: it spawns it with
 * an argument array (never a shell string), parses every stdout line with zod (junk lines are
 * ignored), matches replies to requests by id, streams tts chunks, and rejects everything pending
 * when the process exits.
 *
 * Privacy: nothing here logs audio, transcripts or request bodies. Worker stderr is forwarded as-is
 * with a "[voice-worker]" prefix; the worker promises never to print audio or transcripts.
 */
import { resolve } from "node:path";
import { z } from "zod";
import type { SpokenLang } from "@agentic/voice-wire";
import { hostEnv, startProcess, which } from "@agentic/kernel";

export type VoiceWorkerErrorCode =
  | "voice_disabled"
  | "worker_unavailable"
  | "worker_crashed"
  | "worker_stopped"
  | "worker_timeout"
  | "worker_error";

export class VoiceWorkerError extends Error {
  constructor(
    readonly code: VoiceWorkerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VoiceWorkerError";
  }
}

/** Models the worker loads. Ids are shared with the settings catalogue (spec "Model ids"). */
export interface LoadConfig {
  stt: string;
  tts: { uk: string; en: string; ru: string };
}

export type WorkerEvent =
  | { ev: "ready" }
  | { ev: "loading"; model: string }
  | { ev: "loaded"; model: string }
  | { ev: "fatal"; message: string }
  /** A voice failed to load and `fallback` speaks `lang` instead (or nothing, when absent). */
  | { ev: "warning"; message: string; model?: string | undefined; lang?: string | undefined; fallback?: string | undefined }
  /** Synthetic: the process exited (crash, kill or dispose). */
  | { ev: "exited" };

export interface TtsStream {
  /** Resolves when the worker reports done, or right away after cancel(). Rejects on error. */
  done: Promise<void>;
  /** Stop a running tts. Later chunks for it are dropped. Idempotent. */
  cancel(): void;
}

/** What the daemon needs from the ears-and-mouth process. Fakes implement this in tests. */
export interface VoiceWorker {
  /** Sends `load` once per distinct config; concurrent callers share the same promise. */
  ensureLoaded(cfg: LoadConfig): Promise<void>;
  /** One speech probability per 512-sample frame; the worker keeps leftovers between calls. */
  vad(pcm: Int16Array): Promise<number[]>;
  vadReset(): Promise<void>;
  /** Smart Turn: probability that the user finished the turn. */
  turn(pcm: Int16Array): Promise<number>;
  stt(pcm: Int16Array, prior: string): Promise<{ text: string; lang: string }>;
  /** Streams 24 kHz PCM16 chunks to `onChunk` in order. */
  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void): TtsStream;
  onEvent(listener: (ev: WorkerEvent) => void): () => void;
  /** true once the process is gone; a dead worker is never reused. */
  readonly exited: boolean;
  /** OS pid while running (diagnostics and tests). */
  readonly pid: number | undefined;
  /** Kill the process and reject everything pending. Resolves after the process exited. `reason` goes to the log. */
  dispose(reason?: string): Promise<void>;
}

// ── stdout line schemas (trust boundary: the worker's output is parsed before use) ──────────

const WorkerEventLine = z.discriminatedUnion("ev", [
  z.object({ ev: z.literal("ready") }),
  z.object({ ev: z.literal("loading"), model: z.string() }),
  z.object({ ev: z.literal("loaded"), model: z.string() }),
  z.object({ ev: z.literal("fatal"), message: z.string() }),
  z.object({
    ev: z.literal("warning"),
    message: z.string().max(500),
    model: z.string().max(100).optional(),
    lang: z.string().max(10).optional(),
    fallback: z.string().max(100).optional(),
  }),
]);

const WorkerReplyLine = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  ok: z.boolean().optional(),
  probs: z.array(z.number().finite()).optional(),
  prob: z.number().finite().optional(),
  text: z.string().optional(),
  lang: z.string().optional(),
  pcm: z.string().optional(),
  done: z.boolean().optional(),
  error: z.string().optional(),
  /** load only: some voice fell back to macOS say for now (e.g. not downloaded yet). */
  degraded: z.boolean().optional(),
});
type WorkerReply = z.infer<typeof WorkerReplyLine>;

/** Request timeouts. Model loads can download weights on the first run, so they get minutes. */
export const WORKER_TIMEOUTS_MS = {
  load: 15 * 60_000,
  vad: 10_000,
  vad_reset: 10_000,
  turn: 15_000,
  stt: 60_000,
  /** tts: longest silence between two chunks of one stream. */
  tts: 60_000,
} as const;

/**
 * The worker script. AGENTIC_VOICE_WORKER_SCRIPT (a path to voice_worker.py) wins: the packaged
 * app sets it to the copy bundled in Contents/Resources, because a `bun build --compile` daemon
 * has no source tree (import.meta.dir is inside the binary). Not to be confused with
 * AGENTIC_VOICE_WORKER_CMD (hub.ts), a JSON argv that replaces the whole command.
 */
export function resolveWorkerScript(env: Record<string, string | undefined>, moduleDir: string): string {
  const override = env["AGENTIC_VOICE_WORKER_SCRIPT"];
  return override ? override : resolve(moduleDir, "../../../../packages/voice-worker/voice_worker.py");
}

export const DEFAULT_WORKER_SCRIPT = resolveWorkerScript(hostEnv(), import.meta.dir);
export const DEFAULT_WORKER_COMMAND: readonly string[] = ["uv", "run", "--script", DEFAULT_WORKER_SCRIPT];

export function pcmToBase64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
}

/** Decodes little-endian PCM16 bytes into an aligned Int16Array (an odd trailing byte is dropped). */
export function bytesToPcm(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.byteLength >> 1);
  new Uint8Array(out.buffer).set(bytes.subarray(0, out.length * 2));
  return out;
}

export function base64ToPcm(b64: string): Int16Array {
  return bytesToPcm(Buffer.from(b64, "base64"));
}

type Pending = {
  op: keyof typeof WORKER_TIMEOUTS_MS;
  onReply: (r: WorkerReply) => "done" | "more";
  reject: (e: VoiceWorkerError) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Proc = ReturnType<typeof spawnWorker>;

function spawnWorker(cmd: string[]) {
  return startProcess(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
}

/** A degraded load (some voice on macOS say) is asked again after this long, or at once if the voices change. */
export const DEGRADED_RETRY_MS = 120_000;

/**
 * The real worker: a child process. `command` defaults to `uv run --script voice_worker.py`;
 * tests pass e.g. `["python3", <path>, "--fake"]`.
 */
export class ProcessVoiceWorker implements VoiceWorker {
  private readonly proc: Proc;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(ev: WorkerEvent) => void>();
  private nextId = 1;
  private loadedKey: string | undefined;
  private loading: { key: string; promise: Promise<void> } | undefined;
  /** Last load that left a voice on macOS say: not retried for a while, so a voice that can't
   * load (offline, broken weights) does not cost every mic click a failed attempt. */
  private degraded: { key: string; at: number } | undefined;
  private readonly degradedRetryMs: number;
  private readonly now: () => number;
  private dead = false;
  /** Why the daemon stopped the worker; unset when the worker went away on its own. */
  private stopReason: string | undefined;
  private readonly exitPromise: Promise<void>;

  /** `opts.path` overrides the PATH searched for the executable (tests). */
  constructor(
    command: readonly string[] = DEFAULT_WORKER_COMMAND,
    opts: { path?: string; degradedRetryMs?: number; now?: () => number } = {},
  ) {
    this.degradedRetryMs = opts.degradedRetryMs ?? DEGRADED_RETRY_MS;
    this.now = opts.now ?? Date.now;
    const exe = command[0];
    if (!exe) throw new VoiceWorkerError("worker_unavailable", "empty voice worker command");
    if (!which(exe, opts.path)) {
      const hint = exe === "uv" ? "install uv: brew install uv" : `"${exe}" is not on PATH`;
      throw new VoiceWorkerError("worker_unavailable", `voice worker cannot start: ${hint}`);
    }
    try {
      this.proc = spawnWorker([...command]);
    } catch (err) {
      throw new VoiceWorkerError("worker_unavailable", `voice worker failed to spawn: ${(err as Error).message}`);
    }
    void this.readStdout();
    void this.readStderr();
    this.exitPromise = this.proc.exited.then(
      (code) => this.onExit(code),
      () => this.onExit(null),
    );
  }

  get exited(): boolean {
    return this.dead;
  }

  get pid(): number | undefined {
    return this.dead ? undefined : this.proc.pid;
  }

  onEvent(listener: (ev: WorkerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  ensureLoaded(cfg: LoadConfig): Promise<void> {
    const key = JSON.stringify({ stt: cfg.stt, tts: { uk: cfg.tts.uk, en: cfg.tts.en, ru: cfg.tts.ru } });
    if (this.loadedKey === key) return Promise.resolve();
    const d = this.degraded;
    if (d?.key === key && this.now() - d.at < this.degradedRetryMs) return Promise.resolve();
    if (this.loading?.key === key) return this.loading.promise;
    // From here the worker no longer holds the old set (full or degraded): going back to it must
    // load again.
    this.loadedKey = undefined;
    this.degraded = undefined;
    const promise = this.simple("load", { stt: cfg.stt, tts: cfg.tts }).then(
      (r) => {
        // A degraded load is not remembered as loaded: it is asked again after the cooldown, or at
        // once when the voices change, and picks up a voice downloaded meanwhile.
        if (r.degraded !== true) {
          this.loadedKey = key;
          this.degraded = undefined;
        } else this.degraded = { key, at: this.now() };
        if (this.loading?.key === key) this.loading = undefined;
      },
      (err: unknown) => {
        if (this.loading?.key === key) this.loading = undefined;
        throw err;
      },
    );
    this.loading = { key, promise };
    return promise;
  }

  async vad(pcm: Int16Array): Promise<number[]> {
    const r = await this.simple("vad", { pcm: pcmToBase64(pcm) });
    if (!r.probs) throw new VoiceWorkerError("worker_error", "vad reply without probs");
    return r.probs;
  }

  async vadReset(): Promise<void> {
    await this.simple("vad_reset", {});
  }

  async turn(pcm: Int16Array): Promise<number> {
    const r = await this.simple("turn", { pcm: pcmToBase64(pcm) });
    if (r.prob === undefined) throw new VoiceWorkerError("worker_error", "turn reply without prob");
    return r.prob;
  }

  async stt(pcm: Int16Array, prior: string): Promise<{ text: string; lang: string }> {
    const r = await this.simple("stt", { pcm: pcmToBase64(pcm), prior });
    return { text: r.text ?? "", lang: r.lang ?? "" };
  }

  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void): TtsStream {
    const id = String(this.nextId++);
    let settle: { resolve: () => void; reject: (e: VoiceWorkerError) => void } | undefined;
    const done = new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.start(id, "tts", { text, lang }, (r) => {
      if (r.pcm !== undefined) {
        onChunk(base64ToPcm(r.pcm));
        return r.done ? "done" : "more";
      }
      if (r.done) return "done";
      return "more";
    }, settle!.reject, settle!.resolve);
    return {
      done,
      cancel: () => {
        const p = this.pending.get(id);
        if (!p) return;
        this.clear(id);
        this.write({ op: "cancel", id });
        settle!.resolve();
      },
    };
  }

  async dispose(reason = "stopped"): Promise<void> {
    if (!this.dead) {
      // Only a worker that is still running is "stopped by the daemon": one that already died
      // on its own (its exit not handled yet) keeps its own exit line.
      if (this.proc.exitCode === null && this.proc.signalCode === null) this.stopReason ??= reason;
      this.failAll(new VoiceWorkerError("worker_stopped", "voice worker stopped"));
      try {
        this.proc.kill();
      } catch {
        // already gone
      }
    }
    await this.exitPromise;
  }

  // ── internals ────────────────────────────────────────────────────────

  /** A request answered by exactly one reply line. */
  private simple(op: Exclude<Pending["op"], "tts">, body: Record<string, unknown>): Promise<WorkerReply> {
    return new Promise<WorkerReply>((resolve, reject) => {
      let reply: WorkerReply | undefined;
      this.start(
        String(this.nextId++),
        op,
        body,
        (r) => {
          reply = r;
          return "done";
        },
        reject,
        () => resolve(reply!),
      );
    });
  }

  private start(
    id: string,
    op: Pending["op"],
    body: Record<string, unknown>,
    onLine: (r: WorkerReply) => "done" | "more",
    reject: (e: VoiceWorkerError) => void,
    resolveDone: () => void,
  ): void {
    if (this.dead) {
      reject(new VoiceWorkerError("worker_crashed", "voice worker is not running"));
      return;
    }
    const arm = () =>
      setTimeout(() => {
        this.clear(id);
        reject(new VoiceWorkerError("worker_timeout", `voice worker ${op} timed out`));
      }, WORKER_TIMEOUTS_MS[op]);
    const entry: Pending = {
      op,
      reject,
      timer: arm(),
      onReply: (r) => {
        if (r.error !== undefined) {
          this.clear(id);
          reject(new VoiceWorkerError("worker_error", `voice worker ${op} failed: ${r.error}`));
          return "done";
        }
        if (onLine(r) === "done") {
          this.clear(id);
          resolveDone();
          return "done";
        }
        clearTimeout(entry.timer);
        entry.timer = arm(); // streaming: the timeout is per chunk
        return "more";
      },
    };
    this.pending.set(id, entry);
    if (!this.write({ op, id, ...body })) {
      this.clear(id);
      reject(new VoiceWorkerError("worker_crashed", "voice worker stdin closed"));
    }
  }

  private clear(id: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
  }

  private write(obj: Record<string, unknown>): boolean {
    if (this.dead) return false;
    try {
      this.proc.stdin.write(JSON.stringify(obj) + "\n");
      // A worker that dies with a write still in the pipe fails the flush with EPIPE later. Its
      // exit already fails every pending request; unhandled, the rejection would end the daemon.
      void Promise.resolve(this.proc.stdin.flush()).catch((err: unknown) => {
        const code = (err as { code?: unknown } | null)?.code;
        console.error(`[voice] a request could not reach the worker (${typeof code === "string" ? code : "write failed"})`);
      });
      return true;
    } catch {
      return false;
    }
  }

  private failAll(err: VoiceWorkerError): void {
    for (const [id, p] of [...this.pending]) {
      this.clear(id);
      p.reject(err);
    }
  }

  private emit(ev: WorkerEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(ev);
      } catch (err) {
        console.error("[voice] worker event listener threw:", (err as Error).message);
      }
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      return; // junk on stdout (a library print): ignored, never echoed (could hold content)
    }
    const ev = WorkerEventLine.safeParse(json);
    if (ev.success) {
      if (ev.data.ev === "fatal") {
        console.error("[voice-worker] fatal:", ev.data.message);
        this.failAll(new VoiceWorkerError("worker_crashed", `voice worker fatal: ${ev.data.message}`));
        try {
          this.proc.kill();
        } catch {
          // already gone
        }
      }
      this.emit(ev.data);
      return;
    }
    const reply = WorkerReplyLine.safeParse(json);
    if (!reply.success) return;
    this.pending.get(reply.data.id)?.onReply(reply.data);
  }

  private async readStdout(): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of this.proc.stdout) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          this.handleLine(line);
        }
      }
      if (buf) this.handleLine(buf);
    } catch {
      // stream torn down on exit
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of this.proc.stderr) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.trim()) console.error("[voice-worker]", line);
        }
      }
      if (buf.trim()) console.error("[voice-worker]", buf);
    } catch {
      // stream torn down on exit
    }
  }

  private onExit(code: number | null): void {
    if (this.dead) return;
    this.dead = true;
    this.loadedKey = undefined;
    this.loading = undefined;
    // A worker that is gone reloads every model on the next voice session (many seconds): the log
    // must say whether the daemon stopped it, or it died (exit code, or the signal that killed it).
    if (this.stopReason !== undefined) console.error(`[voice] worker stopped by the daemon: ${this.stopReason}`);
    else console.error(`[voice] worker exited on its own (code ${code ?? "?"}, signal ${this.proc.signalCode ?? "none"})`);
    this.failAll(new VoiceWorkerError("worker_crashed", `voice worker exited (code ${code ?? "?"})`));
    this.emit({ ev: "exited" });
  }
}
