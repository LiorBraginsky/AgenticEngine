import { background } from "@agentic/kernel";
import { z } from "zod";
import type { ServerMessage, SpokenLang } from "@agentic/voice-wire";
import type { ReplyTap } from "./reply-tap.js";
import type { TraceSink } from "@agentic/kernel";
import { DEFAULT_VOICE_SETTINGS, VoiceSession, type AnnounceOptions, type AnnounceResult, type BridgeLink, type VoiceSettings } from "./voice-session.js";
import { DEFAULT_WORKER_COMMAND, ProcessVoiceWorker, VoiceWorkerError, type VoiceWorker } from "./worker-host.js";

export interface VoiceHubOptions {
  enabled?: boolean;
  workerCommand?: readonly string[];
  idleMs?: number;
  prewarm?: boolean;
  bargeIn?: boolean;
  interim?: boolean;
  replies?: ReplyTap;
  settings?: () => VoiceSettings;
  bridge?: BridgeLink;
  trace?: TraceSink;
  createWorker?: (command: readonly string[]) => VoiceWorker;
}

export interface VoiceSocket {
  readonly data: object;
  send(data: string | Uint8Array): number;
  close?(code?: number, reason?: string): void;
}

export const VOICE_OFF_CLOSE_CODE = 1000;

export const FATE_WAIT_MAX_MS = 10_000;
const SPOKEN_LINKS_MAX = 64;

function withDeadline<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const CommandFromEnv = z.array(z.string().min(1)).min(1);

export function voiceHubOptionsFromEnv(env: Record<string, string | undefined>): VoiceHubOptions {
  const opts: VoiceHubOptions = { enabled: env.AGENTIC_VOICE === "1" };
  const rawCmd = env.AGENTIC_VOICE_WORKER_CMD;
  if (rawCmd) {
    let json: unknown;
    try {
      json = JSON.parse(rawCmd);
    } catch {
      json = undefined;
    }
    const cmd = CommandFromEnv.safeParse(json);
    if (cmd.success) opts.workerCommand = cmd.data;
    else console.error("[voice] AGENTIC_VOICE_WORKER_CMD is not a JSON string array; using the default");
  }
  const idle = Number(env.AGENTIC_VOICE_IDLE_MS);
  if (env.AGENTIC_VOICE_IDLE_MS !== undefined && Number.isFinite(idle) && idle >= 0) opts.idleMs = idle;
  if (env.AGENTIC_VOICE_BARGE_IN === "0") opts.bargeIn = false;
  opts.prewarm = env.AGENTIC_VOICE_PREWARM !== "0";
  opts.interim = env.AGENTIC_VOICE_INTERIM !== "0";
  return opts;
}

export const liveVoiceHubs = new Set<VoiceHub>();

export class VoiceHub {
  private readonly sessions = new Map<object, VoiceSession>();
  private readonly spokenLinks = new Set<string>();
  private readonly sockets = new Map<object, VoiceSocket>();
  private readonly ended = new WeakSet<object>();
  private readonly opts: VoiceHubOptions;
  private worker: VoiceWorker | undefined;
  private readonly fallbacks = new Map<string, { model: string; fallback: string }>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private vadOwner: VoiceSession | undefined;

  constructor(opts: VoiceHubOptions = {}) {
    this.opts = { ...opts };
    liveVoiceHubs.add(this);
  }

  get enabled(): boolean {
    return this.opts.enabled !== false;
  }

  setEnabled(on: boolean): void {
    if (this.stopped || this.enabled === on) return;
    this.opts.enabled = on;
    if (on) {
      if (this.opts.prewarm) background(this.prewarm(), "voice");
      return;
    }
    for (const [key, session] of [...this.sessions]) this.end(key, session);
    this.armIdle();
  }

  opened(ws: VoiceSocket): void {
    if (this.stopped) return;
    if (!this.enabled) {
      this.ended.add(ws.data);
      ws.close?.(VOICE_OFF_CLOSE_CODE, "voice is off");
      return;
    }
    if (!this.sessions.has(ws.data)) this.open(ws);
  }

  private end(key: object, session: VoiceSession): void {
    const ws = this.sockets.get(key);
    this.sessions.delete(key);
    this.sockets.delete(key);
    this.ended.add(key);
    if (this.vadOwner === session) this.vadOwner = undefined;
    session.close("voice switched off");
    ws?.close?.(VOICE_OFF_CLOSE_CODE, "voice is off");
  }

  message(ws: VoiceSocket, raw: string | Uint8Array): void {
    if (this.stopped || this.ended.has(ws.data)) return;
    try {
      const session = this.sessions.get(ws.data) ?? this.open(ws);
      if (typeof raw === "string") session.handleText(raw);
      else session.handleBinary(raw);
    } catch (err) {
      console.error("[voice] frame handling failed:", (err as Error).message);
    }
  }

  close(ws: VoiceSocket): void {
    const session = this.sessions.get(ws.data);
    if (!session) return;
    this.sessions.delete(ws.data);
    this.sockets.delete(ws.data);
    if (this.vadOwner === session) this.vadOwner = undefined;
    session.close();
    if (this.sessions.size === 0) this.armIdle();
  }

  announce(text: string, opts?: AnnounceOptions): AnnounceResult {
    if (this.stopped) return { spoken: false, reason: "daemon stopping" };
    const owner = this.speaker();
    if (!owner) return { spoken: false, reason: "Engine voice is not on (no open voice session)" };
    return owner.announce(text, opts);
  }

  get canSpeak(): boolean {
    return !this.stopped && this.speaker() !== undefined;
  }

  get canSpeakFirst(): boolean {
    const s = this.stopped ? undefined : this.speaker();
    return s !== undefined && !s.isMuted;
  }

  endAfterReply(clientSessionId: string): boolean {
    if (this.stopped) return false;
    return [...this.sessions.values()].some((s) => s.endAfterReply(clientSessionId));
  }

  turnKept(clientSessionId: string): Promise<boolean> {
    if (this.stopped) return Promise.resolve(true);
    for (const s of this.sessions.values()) {
      const fate = s.gate.kept(clientSessionId);
      if (fate) return withDeadline(fate, FATE_WAIT_MAX_MS, true);
    }
    return Promise.resolve(true);
  }

  async inputOf(clientSessionId: string): Promise<"voice" | "text"> {
    if (!this.stopped) await Promise.all([...this.sessions.values()].map((s) => s.gate.linked(clientSessionId)));
    return this.spoken(clientSessionId) ? "voice" : "text";
  }

  spoken(clientSessionId: string): boolean {
    return this.spokenLinks.has(clientSessionId);
  }

  private noteSpoken(clientSessionId: string): void {
    this.spokenLinks.delete(clientSessionId);
    this.spokenLinks.add(clientSessionId);
    if (this.spokenLinks.size > SPOKEN_LINKS_MAX) {
      const oldest = this.spokenLinks.values().next().value;
      if (oldest !== undefined) this.spokenLinks.delete(oldest);
    }
  }

  spokenLang(): SpokenLang | undefined {
    return this.speaker()?.spokenLang;
  }

  private speaker(): VoiceSession | undefined {
    return this.vadOwner?.canSpeak ? this.vadOwner : [...this.sessions.values()].find((s) => s.canSpeak);
  }

  bridgeChanged(): void {
    for (const s of this.sessions.values()) s.bridgeChanged();
  }

  stop(): void {
    this.stopped = true;
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
    this.sockets.clear();
    this.clearIdle();
    this.killWorker("the daemon is stopping");
    liveVoiceHubs.delete(this);
  }

  stats(): { sessions: number; workerPid: number | undefined; idleTimer: boolean } {
    return { sessions: this.sessions.size, workerPid: this.worker?.pid, idleTimer: this.idleTimer !== undefined };
  }

  private open(ws: VoiceSocket): VoiceSession {
    const session: VoiceSession = new VoiceSession({
      send: (msg: ServerMessage) => {
        if (msg.type === "user_turn") session.gate.sentToApp(msg.turn_id);
        if (msg.type === "turn_retracted") session.gate.retracted(msg.turn_id);
        ws.send(JSON.stringify(msg));
      },
      sendAudio: (pcm) => {
        ws.send(pcm);
      },
      acquireWorker: () => this.acquireWorker(session),
      settings: this.opts.settings ?? (() => DEFAULT_VOICE_SETTINGS),
      bargeIn: this.opts.bargeIn ?? true,
      interim: this.opts.interim ?? false,
      ...(this.opts.replies ? { replies: this.opts.replies } : {}),
      ...(this.opts.bridge ? { bridge: this.opts.bridge } : {}),
      ...(this.opts.trace ? { trace: this.opts.trace } : {}),
      fallbackFor: (lang, model) => this.fallbackFor(lang, model),
      onLinked: (id) => this.noteSpoken(id),
    });
    this.sessions.set(ws.data, session);
    this.sockets.set(ws.data, ws);
    this.clearIdle();
    return session;
  }

  private acquireWorker(session: VoiceSession): VoiceWorker {
    if (this.stopped) throw new Error("voice hub stopped");
    if (this.opts.enabled === false) {
      throw new VoiceWorkerError("voice_disabled", "voice is off: turn it on in Settings → Voice (or start the daemon with AGENTIC_VOICE=1)");
    }
    this.clearIdle();
    const prev = this.vadOwner;
    this.vadOwner = session;
    if (prev && prev !== session) prev.replaced();
    return this.spawnWorker();
  }

  private spawnWorker(): VoiceWorker {
    if (!this.worker || this.worker.exited) {
      const cmd = this.opts.workerCommand ?? DEFAULT_WORKER_COMMAND;
      const worker = this.opts.createWorker ? this.opts.createWorker(cmd) : new ProcessVoiceWorker(cmd);
      this.worker = worker;
      this.fallbacks.clear();
      worker.onEvent((ev) => {
        if (this.worker !== worker) return;
        if (ev.ev === "warning") {
          console.error("[voice] worker warning:", ev.message);
          this.opts.trace?.record({ kind: "voice-warning", message: ev.message });
          if (ev.lang && ev.model) this.fallbacks.set(ev.lang, { model: ev.model, fallback: ev.fallback ?? "nothing (silent)" });
        } else if (ev.ev === "loaded") {
          for (const [lang, f] of [...this.fallbacks]) if (f.model === ev.model) this.fallbacks.delete(lang);
        } else if (ev.ev === "exited") {
          this.fallbacks.clear();
        }
      });
    }
    return this.worker;
  }

  fallbackFor(lang: string, model: string): string | undefined {
    const f = this.fallbacks.get(lang);
    return f && f.model === model ? f.fallback : undefined;
  }

  async prewarm(): Promise<void> {
    if (this.stopped || !this.enabled) return;
    let worker: VoiceWorker | undefined;
    try {
      worker = this.spawnWorker();
      const s = (this.opts.settings ?? (() => DEFAULT_VOICE_SETTINGS))();
      await worker.ensureLoaded({ stt: s.stt, tts: s.tts, ...(s.added ? { added: s.added } : {}) });
      console.log("[voice] models loaded ahead of the first voice session");
    } catch (err) {
      console.error("[voice] prewarm failed:", err instanceof Error ? err.message : String(err));
    } finally {
      if (worker && !this.stopped && this.worker === worker && this.sessions.size === 0) this.armIdle();
    }
  }

  private armIdle(): void {
    this.clearIdle();
    if (!this.worker) return;
    if (!this.enabled) {
      this.killWorker("voice was turned off");
      return;
    }
    const idleMs = this.opts.idleMs;
    if (idleMs === undefined) return;
    if (idleMs <= 0) {
      this.killWorker("no voice session is open");
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.sessions.size === 0) this.killWorker(`no voice session for ${Math.round(idleMs / 1000)} s`);
    }, idleMs);
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private killWorker(reason: string): void {
    const w = this.worker;
    this.worker = undefined;
    if (w) background(w.dispose(reason), "voice");
  }
}
