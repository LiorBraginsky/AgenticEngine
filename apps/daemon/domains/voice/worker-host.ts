import { resolve } from "node:path";
import { SpokenLang } from "@agentic/voice-wire";
import { VOICE_HELPERS, VOICE_MODELS, VOICE_PRINTS, type SpeechSpeed } from "@agentic/contracts";
import { base64ToPcm, pcmToBase64, WorkerEventLine, WorkerReplyLine, type WorkerReply } from "./worker-protocol.js";
import { foreignByText, hearAgain, type Heard, type ListenModels, type ListenOptions } from "./listening.js";
import { spawnWorker } from "./worker-process.js";
import type { Turns, TurnTakerOptions } from "./taker-options.js";
import { background, hostEnv, which } from "@agentic/kernel";

export { bytesToPcm } from "./worker-protocol.js";

export type VoiceWorkerErrorCode =
  | "voice_disabled"
  | "worker_unavailable"
  | "model_missing"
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

const FATAL = new Set(["worker_crashed", "worker_stopped", "worker_unavailable"]);
export const isFatal = (err: unknown): err is VoiceWorkerError => err instanceof VoiceWorkerError && FATAL.has(err.code);

export interface LoadConfig {
  stt: string;
  tts: Readonly<Partial<Record<SpokenLang, string>>>;
  added?: readonly SpokenLang[];
  listen?: ListenModels;
  cloudHears?: boolean;
  speakers?: Readonly<Record<string, string>>;
  speakFirst?: readonly SpokenLang[];
}

export type RunningModels = Pick<LoadConfig, "listen" | "tts"> & { stt?: string };

export type WorkerEvent =
  | { ev: "ready" }
  | { ev: "loading"; model: string }
  | { ev: "loaded"; model: string }
  | { ev: "fatal"; message: string }
  | { ev: "warning"; message: string; model?: string | undefined; label?: string | undefined; lang?: string | undefined; fallback?: string | undefined; why?: string | undefined; during?: "loading" | "speaking" | undefined }
  | { ev: "exited" };

export interface TtsStream {
  done: Promise<void>;
  cancel(): void;
}

export interface VoiceWorker {
  ensureLoaded(cfg: LoadConfig, opts?: { again?: () => LoadConfig }): Promise<void>;
  vad(pcm: Int16Array): Promise<number[]>;
  vadReset(): Promise<void>;
  turn(pcm: Int16Array): Promise<number>;
  voices(pcm: Int16Array): Promise<Float32Array[]>;
  stt(pcm: Int16Array, prior: string, opts?: ListenOptions): Promise<Heard>;
  warm?(lang: SpokenLang): void;
  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void, speed?: SpeechSpeed, voiceOf?: SpokenLang): TtsStream;
  onEvent(listener: (ev: WorkerEvent) => void): () => void;
  readonly sendsAudioAway?: boolean;
  running?(): RunningModels | "failed" | undefined;
  hearsWith?(): string | undefined;
  speaksWith?(lang?: SpokenLang): string | undefined;
  retryCloud?(): void;
  turns?(opts: TurnTakerOptions): Turns;
  readonly exited: boolean;
  readonly pid: number | undefined;
  dispose(reason?: string): Promise<void>;
}

export const WORKER_TIMEOUTS_MS = {
  load: 15 * 60_000,
  vad: 10_000,
  vad_reset: 10_000,
  turn: 15_000,
  voices: 3_000,
  stt: 60_000,
  tts: 60_000,
} as const;

export function resolveWorkerScript(env: Record<string, string | undefined>, moduleDir: string): string {
  const override = env["AGENTIC_VOICE_WORKER_SCRIPT"];
  return override ? override : resolve(moduleDir, "../../../../packages/voice-worker/voice_worker.py");
}

export const DEFAULT_WORKER_SCRIPT = resolveWorkerScript(hostEnv(), import.meta.dir);
export const DEFAULT_WORKER_COMMAND: readonly string[] = ["uv", "run", "--script", DEFAULT_WORKER_SCRIPT];

export function repairCommandFor(command: readonly string[]): readonly string[] | undefined {
  const [exe, sub, ...rest] = command;
  return exe === "uv" && sub === "run" ? [exe, sub, "--refresh", ...rest] : undefined;
}

type Pending = {
  op: keyof typeof WORKER_TIMEOUTS_MS;
  onReply: (r: WorkerReply) => "done" | "more";
  reject: (e: VoiceWorkerError) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Proc = ReturnType<typeof spawnWorker>;

export type AbsentModels = (ids: readonly string[]) => readonly string[];

export const SYSTEM_VOICE = "macos-say";
const HELPER_IDS = VOICE_HELPERS.map((h) => h.id);

export const DEGRADED_RETRY_MS = 120_000;

export class ProcessVoiceWorker implements VoiceWorker {
  private proc: Proc;
  private repair: readonly string[] | undefined;
  private sentBeforeReady: string[] = [];
  private disposed = false;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(ev: WorkerEvent) => void>();
  private nextId = 1;
  private loadedKey: string | undefined;
  private loading: { key: string; promise: Promise<void> } | undefined;
  private degraded: { key: string; at: number } | undefined;
  private readonly degradedRetryMs: number;
  private readonly now: () => number;
  private readonly absent: AbsentModels | undefined;
  private ears: { listen: ListenModels; added: readonly SpokenLang[] } = { listen: {}, added: [] };
  private inUse: { stt?: string; ears: readonly string[]; tts: LoadConfig["tts"] } | "failed" | undefined;
  private readonly deafEars = new Set<string>();
  private readonly stoodIn = new Set<string>();
  private plan: { key: string; tts: LoadConfig["tts"]; rest: Record<string, unknown> } | undefined;
  private readonly spokenBy = new Map<string, string>();
  private readonly wantedLangs = new Set<string>();
  private readonly warming = new Map<string, Promise<void>>();
  private dead = false;
  private stopReason: string | undefined;
  private readonly exitPromise: Promise<void>;

  constructor(
    command: readonly string[] = DEFAULT_WORKER_COMMAND,
    opts: { path?: string; degradedRetryMs?: number; now?: () => number; repairCommand?: readonly string[]; absent?: AbsentModels } = {},
  ) {
    this.degradedRetryMs = opts.degradedRetryMs ?? DEGRADED_RETRY_MS;
    this.now = opts.now ?? Date.now;
    this.absent = opts.absent;
    this.repair = opts.repairCommand ?? repairCommandFor(command);
    const exe = command[0];
    if (!exe) throw new VoiceWorkerError("worker_unavailable", "empty voice worker command");
    if (!which(exe, opts.path)) {
      const hint = exe === "uv" ? "install uv: brew install uv" : `"${exe}" is not on PATH`;
      throw new VoiceWorkerError("worker_unavailable", `voice worker cannot start: ${hint}`);
    }
    try {
      this.proc = spawnWorker([...command], this.absent !== undefined);
    } catch (err) {
      throw new VoiceWorkerError("worker_unavailable", `voice worker failed to spawn: ${(err as Error).message}`);
    }
    this.exitPromise = this.follow();
  }

  private async follow(): Promise<void> {
    const { proc } = this;
    background(this.readStdout(proc), "voice");
    background(this.readStderr(proc), "voice");
    const code = await proc.exited.catch(() => null);
    if (code !== 0 && code !== null && proc.signalCode === null && this.startRepaired()) return this.follow();
    this.onExit(code);
  }

  private startRepaired(): boolean {
    const command = this.repair;
    if (command === undefined || this.disposed) return false;
    this.repair = undefined;
    const sent = this.sentBeforeReady.splice(0);
    console.error("[voice] the worker could not start; starting it once more with its libraries checked again");
    try {
      this.proc = spawnWorker([...command], this.absent !== undefined);
    } catch {
      return false;
    }
    for (const line of sent) this.writeLine(line);
    return true;
  }

  running(): RunningModels | "failed" | undefined {
    if (this.dead || this.inUse === undefined || this.inUse === "failed") return this.dead ? undefined : this.inUse;
    const { ears, ...rest } = this.inUse;
    return { ...rest, listen: Object.fromEntries(Object.entries(this.ears.listen).filter(([, model]) => ears.includes(model) && !this.deafEars.has(model))) };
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

  ensureLoaded(asked: LoadConfig, opts: { again?: () => LoadConfig } = {}): Promise<void> {
    const wanted = asked.cloudHears ? { ...asked, listen: {} } : asked;
    const listener = wanted.cloudHears ? [] : [wanted.stt];
    const absent = this.absent?.([...HELPER_IDS, VOICE_PRINTS.id, ...listener, ...Object.values(wanted.listen ?? {}), ...Object.values(wanted.tts)]) ?? [];
    const needed = [...HELPER_IDS, ...listener].find((id) => absent.includes(id));
    if (needed !== undefined) {
      return Promise.reject(new VoiceWorkerError("model_missing", `${needed} is not downloaded: download it in Settings → Voice`));
    }
    const silent = Object.entries(wanted.tts).filter(([, model]) => absent.includes(model));
    const cfg = { ...wanted, tts: { ...wanted.tts, ...Object.fromEntries(silent.map(([lang]) => [lang, SYSTEM_VOICE])) } };
    for (const [lang, model] of silent) {
      this.stoodIn.add(model);
      this.emit({ ev: "warning", message: `${model} is not downloaded; using ${SYSTEM_VOICE} for ${lang}`, model, lang, fallback: SYSTEM_VOICE, why: "not downloaded", during: "loading" });
    }
    const listen = Object.fromEntries(Object.entries(wanted.listen ?? {}).filter(([, model]) => model !== cfg.stt && !absent.includes(model)));
    const ears = [...new Set(Object.values(listen))].sort();
    const added = [...(cfg.added ?? [])].sort();
    const speakers = Object.fromEntries(Object.entries(cfg.speakers ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
    const prints = !absent.includes(VOICE_PRINTS.id);
    const key = JSON.stringify({ stt: listener, tts: Object.entries(cfg.tts).sort(([a], [b]) => (a < b ? -1 : 1)), added, ears, speakers, prints });
    this.ears = { listen, added };
    const first: readonly string[] = wanted.speakFirst ?? Object.keys(cfg.tts);
    const firstVoices = (): Promise<void> => Promise.all(first.map((lang) => this.voiceReady(lang))).then(() => undefined);
    if (!opts.again && this.loadedKey === key) return firstVoices();
    const d = this.degraded;
    if (!opts.again && d?.key === key && this.now() - d.at < this.degradedRetryMs) return firstVoices();
    if (opts.again && this.loading) return this.loading.promise.catch(() => {}).then(() => this.ensureLoaded(opts.again?.() ?? cfg, opts));
    if (this.loading?.key === key) return this.loading.promise.then(firstVoices);
    this.loadedKey = undefined;
    this.degraded = undefined;
    this.warming.clear();
    this.plan = { key, tts: cfg.tts, rest: { ...(cfg.cloudHears ? {} : { stt: cfg.stt }), added, speakers, prints, ...(ears.length > 0 ? { listen: ears } : {}) } };
    const promise = this.load(this.plan, first).then(
      (degraded) => {
        this.inUse = { ...(cfg.cloudHears ? {} : { stt: cfg.stt }), ears, tts: cfg.tts };
        if (!degraded) {
          this.loadedKey = key;
          this.degraded = undefined;
          this.backOnDisk(Object.values(cfg.tts));
        } else this.degraded = { key, at: this.now() };
        if (this.loading?.key === key) this.loading = undefined;
      },
      (err: unknown) => {
        this.inUse ??= "failed";
        if (this.loading?.key === key) this.loading = undefined;
        throw err;
      },
    );
    this.loading = { key, promise };
    return promise;
  }

  private async load(plan: NonNullable<typeof this.plan>, langs: readonly string[]): Promise<boolean> {
    for (const lang of langs) this.wantedLangs.add(lang);
    const chosen = Object.entries(plan.tts);
    const models = new Set(chosen.flatMap(([lang, model]) => (this.wantedLangs.has(lang) ? [model] : [])));
    const tts = chosen.filter(([, model]) => models.has(model));
    const { degraded } = await this.simple("load", { ...plan.rest, tts: Object.fromEntries(tts) });
    this.spokenBy.clear();
    for (const [lang, model] of tts) this.spokenBy.set(lang, model);
    return degraded === true;
  }

  private voiceReady(lang: string): Promise<void> {
    const plan = this.plan;
    const model = Object.entries(plan?.tts ?? {}).find(([l]) => l === lang)?.[1];
    if (plan === undefined || model === undefined || this.spokenBy.get(lang) === model) return Promise.resolve();
    const running = this.warming.get(model);
    if (running) return running;
    const loading = this.load(plan, [lang])
      .then((degraded) => {
        if (!degraded || this.plan !== plan) return;
        this.loadedKey = undefined;
        this.degraded = { key: plan.key, at: this.now() };
      })
      .finally(() => this.warming.get(model) === loading && this.warming.delete(model));
    this.warming.set(model, loading);
    return loading;
  }

  warm(lang: SpokenLang): void {
    background(this.voiceReady(lang), "voice");
  }

  private backOnDisk(speaking: readonly string[]): void {
    for (const model of this.stoodIn) {
      if (speaking.includes(model) && this.stoodIn.delete(model)) this.emit({ ev: "loaded", model });
    }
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

  async voices(pcm: Int16Array): Promise<Float32Array[]> {
    try {
      const { voices } = await this.simple("voices", { pcm: pcmToBase64(pcm) });
      return (voices ?? []).map((v) => Float32Array.from(v));
    } catch (err) {
      console.error(`[voice] no voice prints of a phrase (${err instanceof VoiceWorkerError ? err.code : "error"})`);
      return [];
    }
  }

  async stt(pcm: Int16Array, prior: string, opts: ListenOptions = {}): Promise<Heard> {
    const audio = pcmToBase64(pcm);
    const offered = !opts.caption && opts.offered?.length ? { offered: opts.offered } : {};
    const hear = async (body: { prior: string; model?: string; lang?: SpokenLang; caption?: true }): Promise<Heard> => {
      const r = await this.simple("stt", { pcm: audio, ...body, ...offered });
      return { text: r.text ?? "", lang: r.lang ?? "", ...(r.foreign ? { foreign: r.foreign } : {}) };
    };
    const first = await hear({ prior, ...(opts.lang ? { lang: opts.lang } : {}), ...(opts.caption ? { caption: true } : {}) });
    if (opts.caption) return first;
    const { listen, added } = this.ears;
    const last = SpokenLang.safeParse(prior);
    const heard = await hearAgain(first, {
      listen,
      known: last.success ? [last.data, ...added] : added,
      hear: (model, lang) => hear({ prior: lang, model }).catch((err: unknown) => {
        if (this.dead) throw err;
        console.error(`[voice] ${model} could not listen; keeping what the first model heard`);
        return first;
      }),
    });
    return foreignByText(heard, added);
  }

  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void, speed?: SpeechSpeed, voiceOf?: SpokenLang): TtsStream {
    const shared = VOICE_MODELS.find((m) => m.id === Object.entries(this.plan?.tts ?? {}).find(([l]) => l === voiceOf)?.[1]);
    const voice = voiceOf !== undefined && shared?.languages.includes(lang) ? voiceOf : lang;
    if (this.plan === undefined || this.spokenBy.has(voice)) return this.speak(text, lang, onChunk, speed, voiceOf);
    let stream: TtsStream | undefined;
    const cancelled = Promise.withResolvers<void>();
    let stopped = false;
    const spoken = this.voiceReady(voice).then(() => (stopped ? undefined : (stream = this.speak(text, lang, onChunk, speed, voiceOf)).done));
    return {
      done: Promise.race([spoken, cancelled.promise]),
      cancel: () => {
        stopped = true;
        stream?.cancel();
        cancelled.resolve();
      },
    };
  }

  private speak(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void, speed?: SpeechSpeed, voiceOf?: SpokenLang): TtsStream {
    const id = String(this.nextId++);
    let settle: { resolve: () => void; reject: (e: VoiceWorkerError) => void } | undefined;
    const done = new Promise<void>((resolve, reject) => {
      settle = { resolve, reject };
    });
    this.start(id, "tts", { text, lang, speed, ...(voiceOf === undefined || voiceOf === lang ? {} : { voice_of: voiceOf }) }, (r) => {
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
    this.disposed = true;
    if (!this.dead) {
      if (this.proc.exitCode === null && this.proc.signalCode === null) this.stopReason ??= reason;
      this.failAll(new VoiceWorkerError("worker_stopped", "voice worker stopped"));
      try {
        this.proc.kill();
      } catch {
      }
    }
    await this.exitPromise;
  }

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
        entry.timer = arm();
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
    const line = JSON.stringify(obj) + "\n";
    if (this.repair !== undefined) this.sentBeforeReady.push(line);
    return this.writeLine(line) || this.repair !== undefined;
  }

  private writeLine(line: string): boolean {
    try {
      const sent = [this.proc.stdin.write(line), this.proc.stdin.flush()];
      Promise.all(sent).catch((err: unknown) => {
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
      return;
    }
    const ev = WorkerEventLine.safeParse(json);
    if (ev.success) {
      if (ev.data.ev === "ready") {
        this.repair = undefined;
        this.sentBeforeReady = [];
      }
      if (ev.data.ev === "loaded") this.deafEars.delete(ev.data.model);
      if (ev.data.ev === "warning" && ev.data.model !== undefined && ev.data.lang === undefined) this.deafEars.add(ev.data.model);
      if (ev.data.ev === "fatal") {
        console.error("[voice-worker] fatal:", ev.data.message);
        this.failAll(new VoiceWorkerError("worker_crashed", `voice worker fatal: ${ev.data.message}`));
        try {
          this.proc.kill();
        } catch {
        }
      }
      this.emit(ev.data);
      return;
    }
    const reply = WorkerReplyLine.safeParse(json);
    if (!reply.success) return;
    this.pending.get(reply.data.id)?.onReply(reply.data);
  }

  private async readStdout(proc: Proc): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of proc.stdout) {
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
    }
  }

  private async readStderr(proc: Proc): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of proc.stderr) {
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
    }
  }

  private onExit(code: number | null): void {
    if (this.dead) return;
    this.dead = true;
    this.loadedKey = undefined;
    this.loading = undefined;
    if (this.stopReason !== undefined) console.error(`[voice] worker stopped by the daemon: ${this.stopReason}`);
    else console.error(`[voice] worker exited on its own (code ${code ?? "?"}, signal ${this.proc.signalCode ?? "none"})`);
    this.failAll(new VoiceWorkerError("worker_crashed", `voice worker exited (code ${code ?? "?"})`));
    this.emit({ ev: "exited" });
  }
}
