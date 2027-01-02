import { ASKED_TURN, type ReplyLang, type ServerMessage, type VoiceState, type VoiceTargetName } from "@agentic/voice-wire";
import type { CaptionEvent } from "./captions.js";
import { VoiceClient, type VoiceSocketFactory } from "./voice-client.js";
import type { PlaybackCounters } from "./playback-meter.js";
import { createMicLevel } from "./mic-level.js";
import { SkippedPhrase } from "./skipped-phrase.js";
import { WorkSign } from "./work-sign.js";
import { background } from "../lifecycle/background.js";

export type VoiceIndicatorState = VoiceState | "muted" | "working";

export interface MicCaptureLike {
  start(onFrame: (frame: Int16Array) => void, onOtherMic?: () => void): Promise<void>;
  stop(): void;
}

export interface SpeechPlayerLike {
  enqueue(pcm: Int16Array): void;
  flush(): void;
  close(): void;
  duck?(on: boolean): void;
  pendingMs?(): number;
  takeCounters?(): PlaybackCounters | undefined;
  textCame?(): void;
}

export interface CaptionTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: CaptionTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface VoiceControllerDeps {
  socketFactory: VoiceSocketFactory;
  token: string;
  createCapture(): MicCaptureLike;
  createPlayer(): SpeechPlayerLike;
  askBrain(text: string, onSent?: (clientSessionId: string) => void, asked?: boolean): Promise<string | undefined>;
  onState(state: VoiceIndicatorState, detail?: string): void;
  onCaption?(ev: CaptionEvent): void;
  onLevel?(level: number): void;
  timers?: CaptionTimers;
  onBridgeStatus?(status: { target: VoiceTargetName; connected: boolean }): void;
  onFallback?(model: string): void;
  url?: string;
}

export const END_DRAIN_MAX_MS = 15_000;
const END_DRAIN_SLACK_MS = 150;
const REPORT_RETRY_MS = 50;
export const MIC_REOPEN_MS = 300;
export const MIC_REOPEN_TRIES = 5;
export const MIC_STEADY_FRAMES = 125;

const MAX_SPEAK_CHARS = 20_000;
const NORMAL_CLOSURE = 1000;
const LISTENS: ReadonlySet<VoiceState> = new Set(["listening", "hearing"]);

export const VOICE_STATE_LABELS: Record<VoiceIndicatorState, string> = {
  idle: "off",
  loading: "loading…",
  listening: "listening",
  hearing: "hearing",
  thinking: "thinking",
  working: "working",
  speaking: "speaking",
  muted: "muted",
  error: "error",
};

const QUIET: ReadonlySet<VoiceState> = new Set(["listening", "idle"]);
const ASKED_LIVES_MS = 60_000;

const FREE_TO_WORK: ReadonlySet<VoiceState> = new Set(["listening", "thinking", "speaking"]);

interface Session {
  gen: number;
  client: VoiceClient;
  player: SpeechPlayerLike;
  capture: MicCaptureLike | undefined;
  micWorked: boolean;
  retracted: Set<string>;
  pending: { turn_id: string; text: string } | undefined;
  brainBusy: boolean;
  dropAudio: boolean;
  lastState: { state: VoiceState; detail?: string };
  captionTimers: Set<unknown>;
  ending: boolean;
  playedTimer: unknown;
  speaking: string | undefined;
  skipped: SkippedPhrase;
  work: WorkSign;
}

export class VoiceController {
  private session: Session | undefined;
  private muted = false;
  private asked: { text: string; until: number } | undefined;
  private gen = 0;
  private target: VoiceTargetName = "engine";
  private readonly levelOf = createMicLevel();

  constructor(private readonly deps: VoiceControllerDeps) {}

  get active(): boolean {
    return this.session !== undefined;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get voiceTarget(): VoiceTargetName {
    return this.target;
  }

  setTarget(target: VoiceTargetName): void {
    this.target = target;
    this.session?.client.send({ type: "voice_target", target });
  }

  ask(text: string): void {
    if (this.session?.ending === true) this.stop();
    this.asked = { text, until: Date.now() + ASKED_LIVES_MS };
    this.hush();
    this.runAsked();
  }

  private runAsked(): void {
    const s = this.session;
    const asked = this.asked;
    if (s === undefined || asked === undefined || s.brainBusy || !QUIET.has(s.lastState.state)) return;
    this.asked = undefined;
    if (Date.now() < asked.until) background(this.runTurn(s, `${ASKED_TURN}${crypto.randomUUID()}`, asked.text), "voice/voice-controller");
  }

  start(replyLang: ReplyLang): void {
    if (this.session !== undefined) return;
    const gen = ++this.gen;
    const player = this.deps.createPlayer();
    const client = new VoiceClient(
      this.deps.socketFactory,
      this.deps.token,
      {
        onMessage: (m) => this.onServerMessage(gen, m),
        onAudio: (pcm) => this.onAudio(gen, pcm),
        onClose: (code) => this.onClientClosed(gen, code),
      },
      this.deps.url,
    );
    const s: Session = {
      gen,
      client,
      player,
      capture: undefined,
      micWorked: false,
      retracted: new Set(),
      pending: undefined,
      brainBusy: false,
      dropAudio: false,
      lastState: { state: "loading", detail: "connecting" },
      captionTimers: new Set(),
      ending: false,
      playedTimer: undefined,
      speaking: undefined,
      skipped: new SkippedPhrase(
        this.deps.timers ?? realTimers,
        (ev) => this.deps.onCaption?.(ev),
        (turnId) => client.send({ type: "answer_skipped", turn_id: turnId }),
      ),
      work: new WorkSign(this.deps.timers ?? realTimers, () => {
        if (this.isLive(s) && FREE_TO_WORK.has(s.lastState.state)) this.showState(s);
      }, () => player.pendingMs?.() ?? 0),
    };
    this.session = s;
    this.deps.onCaption?.({ type: "reset" });
    this.deps.onState("loading", "connecting");
    client.connect();
    client.send({ type: "voice_start", reply_lang: replyLang });
    if (this.target !== "engine") client.send({ type: "voice_target", target: this.target });
    if (this.muted) {
      client.send({ type: "mute", muted: true });
      this.deps.onState("muted");
    } else {
      this.openMic(s);
    }
  }

  stop(): void {
    this.teardown();
    this.deps.onState("idle");
  }

  answerSkipped(turnId: string): void {
    this.session?.skipped.answer(turnId);
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    const s = this.session;
    if (s === undefined) return;
    this.reportPlayback(s);
    if (muted) {
      s.skipped.clear();
      s.capture?.stop();
      s.capture = undefined;
      s.client.send({ type: "mute", muted: true });
      this.deps.onState("muted");
    } else {
      s.client.send({ type: "mute", muted: false });
      this.showState(s);
      if (!s.ending) this.openMic(s);
    }
  }

  hush(): void {
    const s = this.session;
    if (s === undefined) return;
    s.dropAudio = true;
    this.clearCaptionTimers(s);
    this.reportCut(s);
    s.player.flush();
    s.client.send({ type: "playback_stopped" });
  }

  private reportPlayback(s: Session): void {
    const played = s.player.takeCounters?.();
    if (played !== undefined) s.client.send({ type: "playback_report", ...played, mic: s.capture !== undefined });
  }

  private reportCut(s: Session): void {
    this.reportPlayback(s);
    this.cancelPlaybackReport(s);
  }

  private reportWhenPlayed(s: Session): void {
    this.cancelPlaybackReport(s);
    const left = Math.max(0, s.player.pendingMs?.() ?? 0);
    s.playedTimer = (this.deps.timers ?? realTimers).set(() => {
      s.playedTimer = undefined;
      if ((s.player.pendingMs?.() ?? 0) > 0) this.reportWhenPlayed(s);
      else this.reportPlayback(s);
    }, left === 0 ? 0 : Math.max(REPORT_RETRY_MS, left));
  }

  private cancelPlaybackReport(s: Session): void {
    if (s.playedTimer !== undefined) (this.deps.timers ?? realTimers).clear(s.playedTimer);
    s.playedTimer = undefined;
  }

  private openMic(s: Session, triesBefore = 0): void {
    const cap = this.deps.createCapture();
    s.capture = cap;
    let tries = triesBefore;
    let frames = 0;
    let closed = false;
    const fail = (why: string): void => {
      this.teardown();
      this.deps.onState("error", `Microphone unavailable: ${why}`);
    };
    const reopen = (why: string): void => {
      closed = true;
      cap.stop();
      if (tries >= MIC_REOPEN_TRIES) return fail(why);
      (this.deps.timers ?? realTimers).set(() => {
        if (this.isLive(s) && s.capture === cap) this.openMic(s, tries + 1);
      }, MIC_REOPEN_MS * 2 ** tries);
    };
    cap.start((frame) => {
      if (!this.isLive(s) || s.capture !== cap) return;
      s.micWorked = true;
      if (++frames === MIC_STEADY_FRAMES) tries = 0;
      s.client.sendAudio(frame);
      this.deps.onLevel?.(LISTENS.has(s.lastState.state) ? this.levelOf(frame) : 0);
    }, () => {
      if (!this.isLive(s) || s.capture !== cap) return;
      this.reportPlayback(s);
      reopen("it keeps going away");
    }).then(
      () => {
        if (!this.isLive(s) || s.capture !== cap) cap.stop();
      },
      (err: unknown) => {
        cap.stop();
        if (closed || !this.isLive(s) || s.capture !== cap) return;
        const why = err instanceof Error ? err.message : String(err);
        const denied = err instanceof Error && err.name === "NotAllowedError";
        if (!denied && (s.micWorked || triesBefore > 0)) reopen(why);
        else fail(why);
      },
    );
  }

  private showState(s: Session): void {
    if (this.muted) return;
    if (s.work.shown && FREE_TO_WORK.has(s.lastState.state)) this.deps.onState("working");
    else this.deps.onState(s.lastState.state, s.lastState.detail);
  }

  private isLive(s: Session): boolean {
    return this.session === s;
  }

  private teardown(): void {
    const s = this.session;
    this.asked = undefined;
    if (s === undefined) return;
    this.reportCut(s);
    this.session = undefined;
    this.clearCaptionTimers(s);
    s.skipped.clear();
    s.work.clear();
    s.capture?.stop();
    s.capture = undefined;
    s.player.flush();
    s.player.close();
    s.client.send({ type: "voice_stop" });
    s.client.close();
  }

  private onClientClosed(gen: number, code: number | undefined): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen) return;
    this.teardown();
    if (code === NORMAL_CLOSURE) this.deps.onState("idle");
    else this.deps.onState("error", "Voice connection lost");
  }

  private onAudio(gen: number, pcm: Int16Array): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen || s.dropAudio) return;
    s.player.enqueue(pcm);
    s.work.soundCame();
  }

  private onServerMessage(gen: number, msg: ServerMessage): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen) return;
    switch (msg.type) {
      case "voice_state":
        if (msg.state === "error") {
          this.teardown();
          this.deps.onState("error", msg.detail);
          return;
        }
        s.lastState = msg.detail === undefined ? { state: msg.state } : { state: msg.state, detail: msg.detail };
        this.showState(s);
        this.runAsked();
        return;
      case "voice_error":
        this.deps.onState("error", msg.message);
        return;
      case "user_turn":
        this.captionUser(s, msg);
        if (s.brainBusy) s.pending = { turn_id: msg.turn_id, text: msg.text };
        else background(this.runTurn(s, msg.turn_id, msg.text), "voice/voice-controller");
        return;
      case "bridge_turn":
        this.captionUser(s, msg);
        return;
      case "turn_skipped":
        if (!this.muted && !s.ending) s.skipped.show(msg.turn_id, msg.text);
        return;
      case "bridge_status":
        this.deps.onBridgeStatus?.({ target: msg.target, connected: msg.connected });
        return;
      case "turn_retracted":
        this.deps.onCaption?.({ type: "retract" });
        s.retracted.add(msg.turn_id);
        s.work.set(msg.turn_id, false);
        if (s.pending?.turn_id === msg.turn_id) s.pending = undefined;
        return;
      case "barge_in":
        s.dropAudio = true;
        this.clearCaptionTimers(s);
        this.reportCut(s);
        s.player.flush();
        s.client.send({ type: "playback_stopped" });
        return;
      case "speak_started":
        this.cancelPlaybackReport(s);
        s.speaking = msg.turn_id;
        s.dropAudio = false;
        s.player.duck?.(false);
        return;
      case "duck":
        s.player.duck?.(msg.on);
        return;
      case "speak_done":
        if (msg.turn_id === s.speaking) this.reportWhenPlayed(s);
        return;
      case "voice_fallback":
        this.deps.onFallback?.(msg.model);
        return;
      case "voice_end":
        this.endAfterPlayback(s);
        return;
      case "user_partial":
        this.deps.onCaption?.({ type: "partial", text: msg.text, ...(msg.draft_chars !== undefined ? { draft: msg.draft_chars } : {}) });
        return;
      case "activity":
        if (!s.retracted.has(msg.turn_id)) this.deps.onCaption?.({ type: "activity", text: msg.label });
        return;
      case "working":
        if (!s.retracted.has(msg.turn_id)) s.work.set(msg.turn_id, msg.on);
        return;
      case "speak_text":
        s.player.textCame?.();
        if (!s.retracted.has(msg.turn_id)) this.captionAtPlayback(s, msg.text);
        return;
    }
  }

  private endAfterPlayback(s: Session): void {
    if (s.ending) return;
    s.ending = true;
    s.skipped.clear();
    this.reportPlayback(s);
    s.capture?.stop();
    s.capture = undefined;
    const timers = this.deps.timers ?? realTimers;
    const wait = Math.min(END_DRAIN_MAX_MS, Math.max(0, s.player.pendingMs?.() ?? 0) + END_DRAIN_SLACK_MS);
    timers.set(() => {
      if (this.isLive(s)) this.stop();
    }, wait);
  }

  private captionUser(s: Session, turn: { turn_id: string; text: string }): void {
    if (!s.skipped.wasAnswered(turn.turn_id)) this.deps.onCaption?.({ type: "user", text: turn.text });
  }

  private captionAtPlayback(s: Session, text: string): void {
    const onCaption = this.deps.onCaption;
    if (onCaption === undefined || s.dropAudio) return;
    const timers = this.deps.timers ?? realTimers;
    const wait = Math.max(0, s.player.pendingMs?.() ?? 0);
    const handle = timers.set(() => {
      s.captionTimers.delete(handle);
      if (this.isLive(s)) onCaption({ type: "engine", text });
    }, wait);
    s.captionTimers.add(handle);
  }

  private clearCaptionTimers(s: Session): void {
    const timers = this.deps.timers ?? realTimers;
    for (const h of s.captionTimers) timers.clear(h);
    s.captionTimers.clear();
  }

  private async runTurn(s: Session, turnId: string, text: string): Promise<void> {
    s.brainBusy = true;
    let reply: string | undefined;
    try {
      reply = await this.deps.askBrain(text, (clientSessionId) => {
        if (this.isLive(s)) {
          s.client.send({ type: "turn_link", turn_id: turnId, client_session_id: clientSessionId });
        }
      }, turnId.startsWith(ASKED_TURN));
    } catch {
      reply = undefined;
    }
    s.brainBusy = false;
    if (!this.isLive(s)) return;
    if (!s.retracted.has(turnId)) {
      s.client.send({ type: "speak", turn_id: turnId, text: (reply ?? "").slice(0, MAX_SPEAK_CHARS) });
    }
    const next = s.pending;
    s.pending = undefined;
    if (next !== undefined) await this.runTurn(s, next.turn_id, next.text);
    else this.runAsked();
  }
}
