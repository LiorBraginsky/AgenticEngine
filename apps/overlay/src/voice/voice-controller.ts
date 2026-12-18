/**
 * DOM-free voice session controller (spec voice-in-app-v1).
 *
 * Ties the `/voice` client, the mic capture, the speech player and the UI indicator together.
 * The brain path is NOT here: a finished `user_turn` goes to the injected `askBrain`, which
 * main.ts implements with the same submit path as typed text (memory, widgets, answer card),
 * and the reply comes back as `speak{turn_id,text}`.
 *
 * Runtime state shared with the daemon (gate 2):
 * - mute: we stop the mic tracks (privacy: the OS indicator goes off) AND send `mute` so the
 *   daemon drops anything in flight.
 * - retracted turns: a reply for a retracted turn is never spoken.
 * - one brain turn at a time: while one is in flight, only the newest arriving turn is queued.
 */
import type { ReplyLang, ServerMessage, VoiceState, VoiceTargetName } from "@agentic/voice-wire";
import type { CaptionEvent } from "./captions.js";
import { VoiceClient, type VoiceSocketFactory } from "./voice-client.js";

/** What the indicator shows: the daemon's state, plus our own "muted". */
export type VoiceIndicatorState = VoiceState | "muted";

export interface MicCaptureLike {
  /** Opens the mic and starts emitting 16 kHz PCM16 frames. Rejects if the mic is unavailable. */
  start(onFrame: (frame: Int16Array) => void): Promise<void>;
  /** Stops every track and closes the audio graph at once. Idempotent. */
  stop(): void;
}

export interface SpeechPlayerLike {
  enqueue(pcm: Int16Array): void;
  /** Stops all playback now and drops anything queued. */
  flush(): void;
  close(): void;
  /** How long until audio enqueued now would start playing (ms); 0 when nothing is queued. */
  pendingMs?(): number;
}

/** Timer seam (tests inject a manual clock). */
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
  /** Runs one brain turn for the transcript; resolves with the reply text, or undefined. */
  /**
   * Send the turn to the brain; resolves with the reply text. `onSent` gets the brain session's
   * client id as soon as the turn is sent, so the daemon can speak the reply while it streams.
   */
  askBrain(text: string, onSent?: (clientSessionId: string) => void): Promise<string | undefined>;
  onState(state: VoiceIndicatorState, detail?: string): void;
  /** Captions for the voice pill (captions.ts). A spoken sentence arrives when its audio starts. */
  onCaption?(ev: CaptionEvent): void;
  timers?: CaptionTimers;
  /** Claude Code bridge status from the daemon (target and whether a session is connected). */
  onBridgeStatus?(status: { target: VoiceTargetName; connected: boolean }): void;
  /** Override for tests; defaults to VOICE_WS_URL. */
  url?: string;
}

/** voice_end: the goodbye already queued plays out first, but never holds the session longer than this. */
export const END_DRAIN_MAX_MS = 15_000;
/** Slack after the queued audio, so its last frame is not cut. */
const END_DRAIN_SLACK_MS = 150;

/** Max `speak.text` length allowed by the wire schema. */
const MAX_SPEAK_CHARS = 20_000;
/** WebSocket close code "normal closure" (RFC 6455 §7.4.1). */
const NORMAL_CLOSURE = 1000;

export const VOICE_STATE_LABELS: Record<VoiceIndicatorState, string> = {
  idle: "off",
  loading: "loading…",
  listening: "listening",
  hearing: "hearing",
  thinking: "thinking",
  speaking: "speaking",
  muted: "muted",
  error: "error",
};

interface Session {
  gen: number;
  client: VoiceClient;
  player: SpeechPlayerLike;
  capture: MicCaptureLike | undefined;
  retracted: Set<string>;
  pending: { turn_id: string; text: string } | undefined;
  brainBusy: boolean;
  /** After barge-in, speech already in transit is dropped until the next speak_started. */
  dropAudio: boolean;
  /** The daemon's last state, shown again on unmute (states are not shown while muted). */
  lastState: { state: VoiceState; detail?: string };
  /** Spoken-sentence captions waiting for their audio to start. */
  captionTimers: Set<unknown>;
  /** voice_end arrived: the goodbye plays out, then stop(); the mic stays closed meanwhile. */
  ending: boolean;
}

export class VoiceController {
  private session: Session | undefined;
  private muted = false;
  private gen = 0;
  /** Who answers spoken turns (spec claude-code-voice-bridge). Kept across sessions. */
  private target: VoiceTargetName = "engine";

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

  /**
   * "claude_code": the daemon sends finished turns to the connected Claude Code session (we get
   * `bridge_turn` and never call the brain); its answers arrive as ordinary speech.
   */
  setTarget(target: VoiceTargetName): void {
    this.target = target;
    this.session?.client.send({ type: "voice_target", target });
  }

  /** Starts a voice session. Call from a user gesture (the player's AudioContext needs one). */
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
      retracted: new Set(),
      pending: undefined,
      brainBusy: false,
      dropAudio: false,
      lastState: { state: "loading", detail: "connecting" },
      captionTimers: new Set(),
      ending: false,
    };
    this.session = s;
    this.deps.onCaption?.({ type: "reset" });
    this.deps.onState("loading", "connecting");
    client.connect();
    client.send({ type: "voice_start", reply_lang: replyLang });
    // A new socket starts at "engine" on the daemon: only a non-default target is sent.
    if (this.target !== "engine") client.send({ type: "voice_target", target: this.target });
    if (this.muted) {
      client.send({ type: "mute", muted: true });
      this.deps.onState("muted");
    } else {
      this.openMic(s);
    }
  }

  /** Ends the session: mic off, playback off, socket closed. Idempotent. */
  stop(): void {
    this.teardown();
    this.deps.onState("idle");
  }

  /** Tray / UI mute. Muting stops the mic tracks immediately; unmuting reopens them. */
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    const s = this.session;
    if (s === undefined) return;
    if (muted) {
      s.capture?.stop();
      s.capture = undefined;
      s.client.send({ type: "mute", muted: true });
      this.deps.onState("muted");
    } else {
      s.client.send({ type: "mute", muted: false });
      this.deps.onState(s.lastState.state, s.lastState.detail);
      if (!s.ending) this.openMic(s); // ending: the daemon stopped listening
    }
  }

  /**
   * The user told the Engine to stop talking: what is playing and queued is dropped, and the
   * daemon stops the reply, the same way as when the user talks over it. The conversation goes on.
   */
  hush(): void {
    const s = this.session;
    if (s === undefined) return;
    s.dropAudio = true;
    this.clearCaptionTimers(s); // sentences that will not play now are not shown
    s.player.flush();
    s.client.send({ type: "playback_stopped" });
  }

  private openMic(s: Session): void {
    const cap = this.deps.createCapture();
    s.capture = cap;
    cap.start((frame) => {
      if (this.isLive(s) && s.capture === cap) s.client.sendAudio(frame);
    }).then(
      () => {
        // Stopped or muted while the permission prompt / graph setup was pending: close it now.
        if (!this.isLive(s) || s.capture !== cap) cap.stop();
      },
      (err: unknown) => {
        cap.stop();
        if (!this.isLive(s) || s.capture !== cap) return;
        const why = err instanceof Error ? err.message : String(err);
        this.teardown();
        this.deps.onState("error", `Microphone unavailable: ${why}`);
      },
    );
  }

  private isLive(s: Session): boolean {
    return this.session === s;
  }

  private teardown(): void {
    const s = this.session;
    if (s === undefined) return;
    this.session = undefined;
    this.clearCaptionTimers(s);
    s.capture?.stop();
    s.capture = undefined;
    s.player.flush();
    s.player.close();
    s.client.send({ type: "voice_stop" });
    s.client.close();
  }

  private onClientClosed(gen: number, code: number | undefined): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen) return; // our own stop(): already torn down
    this.teardown();
    // 1000 (normal closure): the daemon ended the session on purpose (voice was switched off in
    // Settings), so voice simply ends. Anything else is a lost connection.
    if (code === NORMAL_CLOSURE) this.deps.onState("idle");
    else this.deps.onState("error", "Voice connection lost");
  }

  private onAudio(gen: number, pcm: Int16Array): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen || s.dropAudio) return;
    s.player.enqueue(pcm);
  }

  private onServerMessage(gen: number, msg: ServerMessage): void {
    const s = this.session;
    if (s === undefined || s.gen !== gen) return;
    switch (msg.type) {
      case "voice_state":
        if (msg.state === "error") {
          // Fatal on the daemon side (it already stopped the session): close the mic too, so the
          // OS indicator goes off and the panel can hide again. Non-fatal errors (tts_failed)
          // arrive as voice_error only.
          this.teardown();
          this.deps.onState("error", msg.detail);
          return;
        }
        s.lastState = msg.detail === undefined ? { state: msg.state } : { state: msg.state, detail: msg.detail };
        if (!this.muted) this.deps.onState(msg.state, msg.detail);
        return;
      case "voice_error":
        this.deps.onState("error", msg.message);
        return;
      case "user_turn":
        this.deps.onCaption?.({ type: "user", text: msg.text });
        if (s.brainBusy) s.pending = { turn_id: msg.turn_id, text: msg.text };
        else void this.runTurn(s, msg.turn_id, msg.text);
        return;
      case "bridge_turn":
        // Answered by Claude Code, not the brain: only a caption here.
        this.deps.onCaption?.({ type: "user", text: msg.text });
        return;
      case "bridge_status":
        this.deps.onBridgeStatus?.({ target: msg.target, connected: msg.connected });
        return;
      case "turn_retracted":
        this.deps.onCaption?.({ type: "retract" });
        s.retracted.add(msg.turn_id);
        if (s.pending?.turn_id === msg.turn_id) s.pending = undefined;
        return;
      case "barge_in":
        s.dropAudio = true;
        this.clearCaptionTimers(s); // sentences that will not play now are not shown
        s.player.flush();
        s.client.send({ type: "playback_stopped" });
        return;
      case "speak_started":
        s.dropAudio = false;
        return;
      case "speak_done":
        return;
      case "voice_end":
        this.endAfterPlayback(s);
        return;
      case "user_partial":
        this.deps.onCaption?.({ type: "partial", text: msg.text });
        return;
      case "activity":
        // A retracted turn's reply is never spoken: its activity would split the merged turn's line.
        if (!s.retracted.has(msg.turn_id)) this.deps.onCaption?.({ type: "activity", text: msg.label });
        return;
      case "speak_text":
        if (!s.retracted.has(msg.turn_id)) this.captionAtPlayback(s, msg.text);
        return;
    }
  }

  /**
   * The user asked Engine to end the conversation (spec voice-end-conversation): the mic closes
   * now (the OS indicator goes off), the goodbye already queued plays out, then voice ends as if
   * the hotkey was pressed: stop() → "idle", and the quick-voice pill hides on that.
   */
  private endAfterPlayback(s: Session): void {
    if (s.ending) return;
    s.ending = true;
    s.capture?.stop();
    s.capture = undefined;
    const timers = this.deps.timers ?? realTimers;
    const wait = Math.min(END_DRAIN_MAX_MS, Math.max(0, s.player.pendingMs?.() ?? 0) + END_DRAIN_SLACK_MS);
    timers.set(() => {
      if (this.isLive(s)) this.stop();
    }, wait);
  }

  /** Shows a spoken sentence when its audio starts: after what is already queued in the player. */
  private captionAtPlayback(s: Session, text: string): void {
    const onCaption = this.deps.onCaption;
    if (onCaption === undefined || s.dropAudio) return;
    const timers = this.deps.timers ?? realTimers;
    // A suspended AudioContext freezes its clock: the caption may then show before the audio.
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
        // Also for a turn already taken back: the daemon then knows this brain session answers
        // it and lets it end without acting (the continuation gate); it never speaks it.
        if (this.isLive(s)) {
          s.client.send({ type: "turn_link", turn_id: turnId, client_session_id: clientSessionId });
        }
      });
    } catch {
      reply = undefined;
    }
    s.brainBusy = false;
    if (!this.isLive(s)) return;
    if (!s.retracted.has(turnId)) {
      // An empty speak still closes the daemon's turn (picker / error / no text reply), so it
      // does not sit in "thinking"; the daemon has nothing to say and returns to listening.
      s.client.send({ type: "speak", turn_id: turnId, text: (reply ?? "").slice(0, MAX_SPEAK_CHARS) });
    }
    const next = s.pending;
    s.pending = undefined;
    if (next !== undefined) await this.runTurn(s, next.turn_id, next.text);
  }
}
