/**
 * Voice hub: the daemon side of `/voice` sockets (spec voice-in-app-v1).
 *
 * One VoiceSession per socket, one shared worker process for all of them. The worker is spawned
 * on first need (`voice_start`) or at daemon start (prewarm) and then stays, models loaded, for
 * as long as the daemon runs and voice is on: the next Talk never waits for a reload. It is killed
 * on daemon stop, when voice is turned off, or after `idleMs` when one is set (tests, dev).
 *
 * index.ts refuses the `/voice` upgrade while voice is off, tags voice sockets at upgrade (after
 * the token + Origin gates) and forwards their open/message/close here; voice frames never reach
 * the frozen-protocol handler.
 */
import { z } from "zod";
import type { ServerMessage, SpokenLang } from "@agentic/voice-wire";
import type { ReplyTap } from "./reply-tap.js";
import type { TraceSink } from "@agentic/kernel";
import { DEFAULT_VOICE_SETTINGS, VoiceSession, type AnnounceOptions, type AnnounceResult, type BridgeLink, type VoiceSettings } from "./voice-session.js";
import { DEFAULT_WORKER_COMMAND, ProcessVoiceWorker, VoiceWorkerError, type VoiceWorker } from "./worker-host.js";

export interface VoiceHubOptions {
  /**
   * false: every voice_start ends with voice_error "voice_disabled" and no worker is spawned.
   * Default true here; apps/daemon/src/compose.ts passes voiceHubOptionsFromEnv(), which is OFF
   * unless AGENTIC_VOICE=1, and Settings → Voice switches it live (setEnabled).
   */
  enabled?: boolean;
  /** Worker command as an argument array. Default: `uv run --script voice_worker.py`. */
  workerCommand?: readonly string[];
  /** Kill the worker this long after the last voice session closed (0 = at once). Not set: never, it stays loaded. */
  idleMs?: number;
  /** Load the models at daemon start (default on with voice; AGENTIC_VOICE_PREWARM=0 turns it off). */
  prewarm?: boolean;
  /** false: ignore mic input while the Engine speaks (AGENTIC_VOICE_BARGE_IN=0). */
  bargeIn?: boolean;
  /**
   * Interim transcripts for the voice pill's captions. Off when not given (tests); compose.ts
   * passes voiceHubOptionsFromEnv(), which turns them on unless AGENTIC_VOICE_INTERIM=0.
   */
  interim?: boolean;
  /** The continuation window in ms (TURN.CONTINUE_MS when not given). */
  continueMs?: number;
  /** The brain's streaming reply text (turn_link); without it speech waits for the whole reply. */
  replies?: ReplyTap;
  /** Model choice; the settings thread will pass its store's getter here. */
  settings?: () => VoiceSettings;
  /** Claude Code bridge: where finished turns go when a socket chose voice_target claude_code. */
  bridge?: BridgeLink;
  /** Who-handled-each-turn trace (heard by, spoken by, voice warnings). */
  trace?: TraceSink;
  /** Test seam: build the worker. */
  createWorker?: (command: readonly string[]) => VoiceWorker;
}

/** The socket surface the hub needs (Bun's ServerWebSocket satisfies it). */
export interface VoiceSocket {
  readonly data: object;
  send(data: string | Uint8Array): number;
  /** Close the socket from the daemon's side. Optional: unit-test sockets that are never closed here leave it out. */
  close?(code?: number, reason?: string): void;
}

/**
 * Close code for a voice socket the daemon ends because voice was switched off: RFC 6455 normal
 * closure. Nothing is sent on the socket first (no voice_disabled: the overlay must not take it
 * as a reason to switch voice back on). Daemon stop closes with 1001, a lost link with 1006.
 */
export const VOICE_OFF_CLOSE_CODE = 1000;

/**
 * Longest a brain waits on the continuation gate. The window itself is TURN.CONTINUE_MS after the
 * turn ended; the taker decides on mic frames, which stop if the overlay stops sending them.
 */
export const FATE_WAIT_MAX_MS = 10_000;
/** Brain sessions remembered as spoken (turn_link seen), oldest dropped first. */
const SPOKEN_LINKS_MAX = 64;

/** `p`, or `fallback` once `ms` passed; the timer is cleared either way. */
function withDeadline<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const CommandFromEnv = z.array(z.string().min(1)).min(1);

/**
 * Options from the daemon's environment (same trust level as the daemon process itself):
 *   AGENTIC_VOICE=1           turn voice on (default OFF until the owner's live Mac test signs it off)
 *   AGENTIC_VOICE_WORKER_CMD  JSON array, e.g. ["python3","/abs/voice_worker.py","--fake"] (tests, dev)
 *   AGENTIC_VOICE_IDLE_MS     kill the worker after this many ms with no voice session (default: never)
 *   AGENTIC_VOICE_BARGE_IN=0  disable barge-in
 *   AGENTIC_VOICE_PREWARM=0   do not load the models at daemon start
 *   AGENTIC_VOICE_INTERIM=0   no interim transcripts (captions of what the user says so far)
 */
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

/** Live hubs, for diagnostics and the daemon tests' leak checks. */
export const liveVoiceHubs = new Set<VoiceHub>();

export class VoiceHub {
  private readonly sessions = new Map<object, VoiceSession>();
  /** client_session_ids a spoken turn was linked to, kept past their voice session's close. */
  private readonly spokenLinks = new Set<string>();
  /** The socket of each session (same keys as `sessions`): switching voice off closes them. */
  private readonly sockets = new Map<object, VoiceSocket>();
  /** Sockets closed because voice was switched off: a frame still in flight on one is dropped. */
  private readonly ended = new WeakSet<object>();
  private readonly opts: VoiceHubOptions; // `enabled` changes with Settings (setEnabled)
  private worker: VoiceWorker | undefined;
  /** Languages the current worker speaks with a stand-in voice: lang → the model that failed and its stand-in. */
  private readonly fallbacks = new Map<string, { model: string; fallback: string }>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private vadOwner: VoiceSession | undefined;

  constructor(opts: VoiceHubOptions = {}) {
    this.opts = { ...opts };
    liveVoiceHubs.add(this);
  }

  /** False when voice is off (AGENTIC_VOICE unset; Settings → Voice turns it on live). */
  get enabled(): boolean {
    return this.opts.enabled !== false;
  }

  /**
   * Settings → Voice changed while the daemon runs. On: the next voice_start works (and the
   * models load now when prewarm is on). Off: every open voice session ends now, its socket is
   * closed (VOICE_OFF_CLOSE_CODE), and the worker with its loaded models goes. The `/voice`
   * upgrade itself is refused while voice is off (index.ts).
   */
  setEnabled(on: boolean): void {
    if (this.stopped || this.enabled === on) return;
    this.opts.enabled = on;
    if (on) {
      if (this.opts.prewarm) void this.prewarm();
      return;
    }
    for (const [key, session] of [...this.sessions]) this.end(key, session);
    this.armIdle(); // voice is off: the worker is killed, no timer is left
  }

  /** A `/voice` socket opened. With voice off (switched off since the upgrade), it is closed at once. */
  opened(ws: VoiceSocket): void {
    if (this.stopped) return;
    if (!this.enabled) {
      this.ended.add(ws.data);
      ws.close?.(VOICE_OFF_CLOSE_CODE, "voice is off");
      return;
    }
    if (!this.sessions.has(ws.data)) this.open(ws);
  }

  /** Voice was switched off: the session stops (nothing is sent on it) and its socket closes. */
  private end(key: object, session: VoiceSession): void {
    const ws = this.sockets.get(key);
    this.sessions.delete(key);
    this.sockets.delete(key);
    this.ended.add(key);
    if (this.vadOwner === session) this.vadOwner = undefined;
    session.close("voice switched off");
    ws?.close?.(VOICE_OFF_CLOSE_CODE, "voice is off");
  }

  /** A frame from a voice socket. Never throws. */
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

  /**
   * Speak Claude Code's words on the voice session that owns the mic (the newest one), or, failing
   * that, on any session that can speak. Never throws.
   */
  announce(text: string, opts?: AnnounceOptions): AnnounceResult {
    if (this.stopped) return { spoken: false, reason: "daemon stopping" };
    const owner = this.speaker();
    if (!owner) return { spoken: false, reason: "Engine voice is not on (no open voice session)" };
    return owner.announce(text, opts);
  }

  /** True when a voice session is open that can speak. */
  get canSpeak(): boolean {
    return !this.stopped && this.speaker() !== undefined;
  }

  /**
   * Speak first (ADR-0022 §4): a session can speak AND the user can stop it by talking, i.e. the
   * speaking session's mic is not muted.
   */
  get canSpeakFirst(): boolean {
    const s = this.stopped ? undefined : this.speaker();
    return s !== undefined && !s.isMuted;
  }

  /**
   * The brain's end_conversation tool (spec voice-end-conversation): the session whose spoken
   * turn this brain session answers ends after that reply. false when no voice turn is linked to it.
   */
  endAfterReply(clientSessionId: string): boolean {
    if (this.stopped) return false;
    return [...this.sessions.values()].some((s) => s.endAfterReply(clientSessionId));
  }

  /**
   * The continuation gate (TURN.CONTINUE_MS): resolves true when the brain answering
   * `clientSessionId` may act on its turn, false when the user went on talking and the turn was
   * taken back (a merged turn is answered instead). A brain session no voice turn is linked to
   * (a typed turn) may act at once; one asked while a spoken turn is open and unlinked first waits
   * for its turn_link (LINK_WAIT_MS), which can arrive just after the brain session starts.
   * Bounded: never waits past `FATE_WAIT_MAX_MS`.
   */
  turnKept(clientSessionId: string): Promise<boolean> {
    if (this.stopped) return Promise.resolve(true);
    for (const s of this.sessions.values()) {
      const fate = s.gate.kept(clientSessionId);
      if (fate) return withDeadline(fate, FATE_WAIT_MAX_MS, true);
    }
    return Promise.resolve(true);
  }

  /**
   * The brain session `clientSessionId` answers a spoken turn (its turn_link arrived), not a typed
   * one. Noted when the link arrives and kept by the hub, so a voice session that closes before the
   * reply ends does not turn a spoken turn into a typed one.
   */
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

  /** The language Engine speaks in on that session, if known. */
  spokenLang(): SpokenLang | undefined {
    return this.speaker()?.spokenLang;
  }

  private speaker(): VoiceSession | undefined {
    return this.vadOwner?.canSpeak ? this.vadOwner : [...this.sessions.values()].find((s) => s.canSpeak);
  }

  /** The bridge connected or went away: every open voice socket hears about it. */
  bridgeChanged(): void {
    for (const s of this.sessions.values()) s.bridgeChanged();
  }

  /** Daemon stop: close every session and kill the worker. */
  stop(): void {
    this.stopped = true;
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
    this.sockets.clear();
    this.clearIdle();
    this.killWorker("the daemon is stopping");
    liveVoiceHubs.delete(this);
  }

  /** Diagnostics: what this hub still holds. */
  stats(): { sessions: number; workerPid: number | undefined; idleTimer: boolean } {
    return { sessions: this.sessions.size, workerPid: this.worker?.pid, idleTimer: this.idleTimer !== undefined };
  }

  private open(ws: VoiceSocket): VoiceSession {
    // acquireWorker's closure runs later (on voice_start), after `session` is initialised.
    const session: VoiceSession = new VoiceSession({
      send: (msg: ServerMessage) => {
        ws.send(JSON.stringify(msg));
      },
      sendAudio: (pcm) => {
        ws.send(pcm);
      },
      acquireWorker: () => this.acquireWorker(session),
      settings: this.opts.settings ?? (() => DEFAULT_VOICE_SETTINGS),
      bargeIn: this.opts.bargeIn ?? true,
      interim: this.opts.interim ?? false,
      ...(this.opts.continueMs !== undefined ? { continueMs: this.opts.continueMs } : {}),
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
    // The worker keeps ONE Silero VAD stream: the newest voice session owns it, an older one ends.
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
          // The voice loaded after all (e.g. downloaded since): its languages no longer fall back.
          for (const [lang, f] of [...this.fallbacks]) if (f.model === ev.model) this.fallbacks.delete(lang);
        } else if (ev.ev === "exited") {
          this.fallbacks.clear();
        }
      });
    }
    return this.worker;
  }

  /** The voice that speaks `lang` in place of `model` because `model` failed to load, if any. */
  fallbackFor(lang: string, model: string): string | undefined {
    const f = this.fallbacks.get(lang);
    return f && f.model === model ? f.fallback : undefined;
  }

  /**
   * Daemon start: spawn the worker and load the chosen models now, so the first mic click does
   * not wait for them (cold load is the biggest part of the first reply's delay). The worker then
   * stays, like after a session. Never throws; a failure is logged and the first session
   * retries the load.
   */
  async prewarm(): Promise<void> {
    if (this.stopped || !this.enabled) return;
    // Spawning is inside the try too: it throws when the worker cannot start (uv not installed),
    // and callers do not await this (boot, Settings → Voice on), so a throw would be an
    // unhandled rejection in the daemon.
    let worker: VoiceWorker | undefined;
    try {
      worker = this.spawnWorker();
      const s = (this.opts.settings ?? (() => DEFAULT_VOICE_SETTINGS))();
      await worker.ensureLoaded({ stt: s.stt, tts: s.tts });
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
    // No idle delay set: the worker stays, so the models are loaded once per app run.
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
    if (w) void w.dispose(reason);
  }
}
