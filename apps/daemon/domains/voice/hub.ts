import { background } from "@agentic/kernel";
import { z } from "zod";
import type { VoiceFallbackView } from "@agentic/contracts";
import type { ModelClient } from "../models/index.js";
import { SpokenLang, type ServerMessage } from "@agentic/voice-wire";
import type { ReplyTap } from "./reply-tap.js";
import type { TraceSink } from "@agentic/kernel";
import type { SpeechCues } from "./speech-cues.js";
import type { AnnounceOptions, AnnounceResult } from "./speech-job.js";
import { identifyLang, loadLangStats } from "./text.js";
import type { CardWords } from "./short-words.js";
import { loadConfigOf, type BridgeLink, type VoiceSettings } from "./session-deps.js";
import { voicesAhead } from "./leading-voice.js";
import { SILENT, speechModels } from "./speech-models.js";
import type { SpeechState } from "@agentic/contracts";
import type { TurnLanguage } from "./conversation-language.js";
import type { LanguageWindow } from "./add-language.js";
import { DEFAULT_VOICE_SETTINGS, VoiceSession } from "./voice-session.js";
import { CloudVoiceWorker, type CloudVoice } from "./cloud-worker.js";
import { DEFAULT_WORKER_COMMAND, ProcessVoiceWorker, VoiceWorkerError, type AbsentModels, type LoadConfig, type VoiceWorker } from "./worker-host.js";

export type VoiceMoment = "began" | "said" | "over";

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
  card?: CardWords;
  trace?: TraceSink;
  cues?: SpeechCues;
  onMoment?: (moment: VoiceMoment) => void;
  createWorker?: (command: readonly string[]) => VoiceWorker;
  absent?: AbsentModels;
  cloud?: CloudVoice;
  brain?: () => ModelClient | undefined;
  lastWords?: () => string | undefined;
  lastReplies?: () => readonly string[];
  languageWindow?: LanguageWindow;
}

export interface VoiceSocket {
  readonly data: object;
  send(data: string | Uint8Array): number;
  close?(code?: number, reason?: string): void;
}

export const VOICE_OFF_CLOSE_CODE = 1000;

export const FATE_WAIT_MAX_MS = 10_000;
const SPOKEN_LINKS_MAX = 64;
export const LEFT_WORDS_MS = 40_000;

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

const fallbackKey = (lang: string, model: string): string => `${lang} ${model}`;

export const liveVoiceHubs = new Set<VoiceHub>();

export class VoiceHub {
  private readonly sessions = new Map<object, VoiceSession>();
  private readonly goingOn = new Map<string, VoiceSession>();
  private leftWords: { startedAt: number; until: number } | undefined;
  private readonly spokenLinks = new Map<string, number>();
  private readonly sockets = new Map<object, VoiceSocket>();
  private readonly ended = new WeakSet<object>();
  private readonly opts: VoiceHubOptions;
  private worker: VoiceWorker | undefined;
  private readonly fallbacks = new Map<string, VoiceFallbackView>();
  private readonly toldFallbacks = new Set<string>();
  private readonly loaded = new Set<string>();
  private heardLang: SpokenLang | undefined;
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
    this.opts.onMoment?.("over");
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
    this.opts.onMoment?.("over");
    if (this.sessions.size === 0) this.armIdle();
  }

  announce(text: string, opts?: AnnounceOptions): AnnounceResult {
    if (this.stopped) return { spoken: false, reason: "daemon stopping" };
    const owner = this.speaker();
    if (!owner) return { spoken: false, reason: "Engine voice is not on (no open voice session)" };
    return owner.announce(text, opts);
  }

  goOn(clientSessionId: string): void {
    const owner = this.stopped ? undefined : this.speaker();
    if (!owner?.goOn(clientSessionId)) return;
    this.noteSpoken(clientSessionId, Date.now());
    this.goingOn.set(clientSessionId, owner);
  }

  wentOn(clientSessionId: string, text = ""): void {
    const owner = this.goingOn.get(clientSessionId);
    this.goingOn.delete(clientSessionId);
    if (!owner?.wentOn(clientSessionId, text) && text !== "") this.announce(text, { langFromText: true });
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

  async languageOf(clientSessionId: string): Promise<TurnLanguage | undefined> {
    if ((await this.inputOf(clientSessionId)) !== "voice") return undefined;
    for (const s of this.sessions.values()) {
      const language = s.languageOf(clientSessionId);
      if (language) return language;
    }
    return undefined;
  }

  speechModels(): SpeechState {
    if (this.stopped || !this.enabled) return "off";
    const running = this.worker?.running?.();
    if (running === "failed") return "failed";
    return speechModels({
      chosen: this.voiceSettings(),
      running,
      hearing: this.opts.cloud?.hearing(),
      speaking: this.opts.cloud?.speaking(),
      absent: this.opts.absent ?? (() => []),
      fallbackFor: (lang, model) => this.fallbackFor(lang, model),
    });
  }

  spoken(clientSessionId: string): boolean {
    return this.spokenLinks.has(clientSessionId);
  }

  spokenFrom(clientSessionId: string): number | undefined {
    const left = this.leftWords;
    return this.spokenLinks.get(clientSessionId) ?? (left && Date.now() < left.until ? left.startedAt : undefined);
  }

  private noteSpoken(clientSessionId: string, startedAt: number): void {
    this.spokenLinks.delete(clientSessionId);
    this.spokenLinks.set(clientSessionId, startedAt);
    if (this.spokenLinks.size > SPOKEN_LINKS_MAX) {
      const oldest = this.spokenLinks.keys().next().value;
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
        if (msg.type === "user_turn") {
          session.gate.sentToApp(msg.turn_id);
          this.opts.onMoment?.("said");
        }
        if (msg.type === "voice_state" && msg.state === "hearing") this.opts.onMoment?.("began");
        if (msg.type === "voice_state" && msg.state === "idle" && msg.detail === undefined) this.opts.onMoment?.("over");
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
      ...(this.opts.card ? { card: this.opts.card } : {}),
      ...(this.opts.trace ? { trace: this.opts.trace } : {}),
      ...(this.opts.cues ? { cues: this.opts.cues } : {}),
      ...(this.opts.brain ? { brain: this.opts.brain } : {}),
      fallbackFor: (lang, model) => this.speaksFor(lang, model, ws),
      onLinked: (id, turnId) => this.noteSpoken(id, session.gate.startedAt(turnId) ?? 0),
      onLeft: (startedAt) => {
        this.leftWords = { startedAt, until: Date.now() + LEFT_WORDS_MS };
      },
      ...(this.opts.lastReplies ? { lastReplies: this.opts.lastReplies } : {}),
      expectedLang: () => this.expectedLang(),
      onHeardLang: (lang) => (this.heardLang = lang),
      ...(this.opts.languageWindow ? { languageWindow: this.opts.languageWindow } : {}),
    });
    this.sessions.set(ws.data, session);
    this.sockets.set(ws.data, ws);
    this.clearIdle();
    return session;
  }

  private acquireWorker(session: VoiceSession): VoiceWorker {
    if (this.stopped) throw new Error("voice hub stopped");
    if (this.opts.enabled === false) {
      throw new VoiceWorkerError("voice_disabled", "voice is off: turn it on in Settings → Voice and language (or start the daemon with AGENTIC_VOICE=1)");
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
      const local = this.opts.createWorker ? this.opts.createWorker(cmd) : new ProcessVoiceWorker(cmd, this.opts.absent ? { absent: this.opts.absent } : {});
      const worker: VoiceWorker = this.opts.cloud ? new CloudVoiceWorker(local, this.opts.cloud, () => this.loadConfig()) : local;
      this.worker = worker;
      this.forgetVoices((f) => !f.trying);
      worker.onEvent((ev) => {
        if (this.worker !== worker) return;
        if (ev.ev === "warning") {
          console.error("[voice] worker warning:", ev.message);
          this.opts.trace?.record({ kind: "voice-warning", message: ev.message });
          if (ev.lang && ev.model) this.fallbacks.set(fallbackKey(ev.lang, ev.model), { lang: ev.lang, model: ev.model, ...(ev.label ? { label: ev.label } : {}), fallback: ev.fallback ?? null, why: ev.why ?? "error", during: ev.during ?? "loading", trying: this.isTrying(ev.model) });
          if (ev.model) this.loaded.delete(ev.model);
        } else if (ev.ev === "loaded") {
          this.loaded.add(ev.model);
          this.toldFallbacks.delete(ev.model);
          for (const [key, f] of [...this.fallbacks]) if (f.model === ev.model) this.fallbacks.delete(key);
        } else if (ev.ev === "exited") {
          this.forgetVoices((f) => !f.trying);
        }
      });
    }
    return this.worker;
  }

  fallbackFor(lang: string, model: string): string | undefined {
    const f = this.fallbacks.get(fallbackKey(lang, model));
    return f ? (this.standIn(f) ?? SILENT) : undefined;
  }

  private standIn({ lang, fallback }: VoiceFallbackView): string | null {
    const next = fallback === null ? undefined : this.fallbacks.get(fallbackKey(lang, fallback));
    return next ? next.fallback : fallback;
  }

  voiceHealth(): { fallbacks: VoiceFallbackView[]; loaded: string[] } {
    const { tts } = this.voiceSettings();
    const speaking = this.opts.cloud?.speaking();
    const fallbacks = [...this.fallbacks.values()].flatMap((f) => ((speaking?.speaks(f.lang) ? speaking.id : tts[f.lang as SpokenLang]) === f.model ? [{ ...f, fallback: this.standIn(f) }] : []));
    return { fallbacks, loaded: [...this.loaded] };
  }

  retryFallback(model: string, filesReady: Promise<void>): boolean {
    const failed = [...this.fallbacks.values()].filter((f) => f.model === model);
    if (failed.length === 0) return false;
    if (this.isTrying(model)) return true;
    if (this.worker?.speaksWith?.() === model) {
      this.retryCloud();
      return true;
    }
    for (const f of failed) f.trying = true;
    background(this.loadAgain(model, filesReady), "voice");
    return true;
  }

  retryCloud(): void {
    this.worker?.retryCloud?.();
    const id = this.worker?.speaksWith?.();
    if (id) this.toldFallbacks.delete(id);
    for (const [key, f] of [...this.fallbacks]) if (f.model === id) this.fallbacks.delete(key);
  }

  private async loadAgain(model: string, filesReady: Promise<void>): Promise<void> {
    let worker: VoiceWorker | undefined;
    try {
      await filesReady;
      if (this.stopped || !this.enabled || !this.isTrying(model)) return;
      this.clearIdle();
      worker = this.spawnWorker();
      await worker.ensureLoaded(this.loadConfig(model), { again: () => this.loadConfig(model) });
    } catch (err) {
      console.error("[voice] trying the voice again failed:", err instanceof Error ? err.message : String(err));
    } finally {
      for (const f of this.fallbacks.values()) if (f.model === model) f.trying = false;
      if (worker && !this.stopped && this.worker === worker && this.sessions.size === 0) this.armIdle();
    }
  }

  private isTrying(model: string): boolean {
    return [...this.fallbacks.values()].some((f) => f.model === model && f.trying);
  }

  private forgetVoices(which: (f: { trying: boolean }) => boolean = () => true): void {
    for (const [key, f] of [...this.fallbacks]) if (which(f)) this.fallbacks.delete(key);
    this.toldFallbacks.clear();
    this.loaded.clear();
  }

  private speaksFor(lang: string, model: string, ws: VoiceSocket): string | undefined {
    const fallback = this.fallbackFor(lang, model);
    if (fallback !== undefined && !this.toldFallbacks.has(model)) {
      this.toldFallbacks.add(model);
      ws.send(JSON.stringify({ type: "voice_fallback", model } satisfies ServerMessage));
    }
    return fallback;
  }

  private voiceSettings(): VoiceSettings {
    return (this.opts.settings ?? (() => DEFAULT_VOICE_SETTINGS))();
  }

  private expectedLang(): SpokenLang {
    const { replyLang, added = [] } = this.voiceSettings();
    if (replyLang !== "auto") return replyLang;
    if (this.heardLang) return this.heardLang;
    const words = this.opts.lastWords?.();
    return (words ? identifyLang(words, added) : added[0]) ?? "en";
  }

  private loadConfig(tried?: string): LoadConfig {
    const s = this.voiceSettings();
    const ahead = voicesAhead(this.expectedLang(), { tts: s.tts, added: s.added ?? [], recent: [] }, this.worker);
    const speakFirst = SpokenLang.options.filter((l) => ahead.includes(l) || (tried !== undefined && s.tts[l] === tried));
    return { speakFirst, ...(this.vadOwner?.keepingSpeakers(this.plan) ?? this.plan) };
  }

  async prewarm(): Promise<void> {
    if (this.stopped || !this.enabled) return;
    let worker: VoiceWorker | undefined;
    try {
      await loadLangStats();
      if (this.stopped || !this.enabled) return;
      worker = this.spawnWorker();
      await worker.ensureLoaded(this.loadConfig());
      console.log("[voice] models loaded ahead of the first voice session");
    } catch (err) {
      console.error("[voice] prewarm failed:", err instanceof Error ? err.message : String(err));
    } finally {
      if (worker && !this.stopped && this.worker === worker && this.sessions.size === 0) this.armIdle();
    }
  }

  get plan(): LoadConfig {
    return loadConfigOf(this.voiceSettings());
  }

  async languagesChanged(): Promise<void> {
    for (const s of this.sessions.values()) s.languagesChanged();
    if (!this.enabled || !this.worker || this.worker.exited) return;
    try {
      await this.worker.ensureLoaded(this.loadConfig());
    } catch (err) {
      console.error("[voice] the changed languages did not load:", err instanceof Error ? err.message : String(err));
    }
  }

  async fetchingTold(model: string, filesReady: Promise<void>): Promise<void> {
    this.toldFallbacks.add(model);
    await filesReady;
    if (this.opts.absent?.([model]).length) this.toldFallbacks.delete(model);
  }

  warmAfter(filesReady: Promise<void>): void {
    background(
      filesReady.then(() => ((this.sessions.size === 0 ? this.opts.prewarm : this.allHere()) ? this.prewarm() : undefined)),
      "voice",
    );
  }

  private allHere(): boolean {
    const { stt, tts, listen, cloudHears } = this.loadConfig();
    return (this.opts.absent?.([...(cloudHears ? [] : [stt, ...Object.values(listen ?? {})]), ...Object.values(tts)]) ?? []).length === 0;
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
    this.forgetVoices();
    if (w) background(w.dispose(reason), "voice");
  }
}
