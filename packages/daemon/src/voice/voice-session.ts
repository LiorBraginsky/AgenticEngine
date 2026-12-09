/**
 * One voice session per `/voice` socket (spec voice-in-app-v1).
 *
 * Text frames are voice-wire JSON (invalid ones ignored); binary frames are mic PCM16 at 16 kHz.
 * The session wires the socket to a TurnTaker (ears) and to the worker's tts (mouth). It never
 * calls the brain: the overlay sends `user_turn.text` as an ordinary session_start on the main
 * socket and sends the reply back here as `speak`.
 *
 * Privacy: no audio, transcript or reply text is logged.
 */
import {
  parseClientMessage,
  SPEECH_SAMPLE_RATE,
  type ReplyLang,
  type ServerMessage,
  type SpokenLang,
  type VoiceState,
} from "@agentic/voice-wire";
import { detectLang, speakableSentences } from "./text.js";
import { TurnTaker, type TakerState } from "./turn-taker.js";
import { bytesToPcm, VoiceWorkerError, type LoadConfig, type TtsStream, type VoiceWorker } from "./worker-host.js";

/** Voice model choice. A settings store will supply it later; until then DEFAULT_VOICE_SETTINGS. */
export interface VoiceSettings {
  stt: string;
  tts: { uk: string; en: string; ru: string };
  replyLang: ReplyLang;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  stt: "parakeet-tdt-0.6b-v3-uk",
  tts: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" },
  replyLang: "auto",
};

/** Largest mic frame accepted (≈ 2 s of 16 kHz PCM16). Bigger frames are dropped. */
export const MAX_MIC_FRAME_BYTES = 64 * 1024;
/** Speech is sent to the overlay in frames of at most 0.5 s. */
const SPEECH_FRAME_SAMPLES = SPEECH_SAMPLE_RATE / 2;

export interface VoiceSessionDeps {
  send(msg: ServerMessage): void;
  sendAudio(pcm: Uint8Array): void;
  /** The shared worker (spawned on first need). Throws VoiceWorkerError when it cannot start. */
  acquireWorker(): VoiceWorker;
  settings(): VoiceSettings;
  now?: () => number;
  bargeIn?: boolean;
  newId?: () => string;
}

type Phase = "off" | "loading" | "active" | "error";

type SpeechJob = { turnId: string; cancelled: boolean; stream: TtsStream | undefined };

export class VoiceSession {
  private readonly deps: VoiceSessionDeps;
  private readonly now: () => number;
  private phase: Phase = "off";
  /** Bumped by stop/close: async work from an older start is dropped. */
  private gen = 0;
  private muted = false;
  private replyLang: ReplyLang = "auto";
  /** Language of the first user turn: the voice when reply_lang is auto. */
  private sessionLang: SpokenLang | undefined;
  private worker: VoiceWorker | undefined;
  private offWorkerEvents: (() => void) | undefined;
  private taker: TurnTaker | undefined;
  private speech: SpeechJob | undefined;
  private playbackTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(deps: VoiceSessionDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  handleText(raw: string): void {
    if (this.closed) return;
    const msg = parseClientMessage(raw);
    if (!msg) return; // unknown / malformed: ignored, like the main protocol
    switch (msg.type) {
      case "voice_start":
        void this.start(msg.reply_lang);
        return;
      case "voice_stop":
        this.stop();
        this.sendState("idle");
        return;
      case "mute":
        this.setMuted(msg.muted);
        return;
      case "speak":
        void this.speak(msg.turn_id, msg.text);
        return;
      case "playback_stopped":
        this.cancelSpeech();
        this.taker?.stopPlayback();
        this.schedulePlaybackTick();
        return;
    }
  }

  handleBinary(bytes: Uint8Array): void {
    if (this.closed) return;
    if (bytes.byteLength > MAX_MIC_FRAME_BYTES) {
      console.error("[voice] mic frame too large, dropped:", bytes.byteLength, "bytes");
      return;
    }
    if (this.phase !== "active" || this.muted || !this.taker) return;
    this.taker.feed(bytesToPcm(bytes));
  }

  /** Socket closed: cancel everything. Safe to call twice. */
  close(): void {
    if (this.closed) return;
    this.stop();
    this.closed = true;
  }

  /**
   * A newer voice session took the worker (one VAD stream per worker: e.g. the webview reloaded
   * before the old socket's close arrived). This session ends; the overlay tears down on the error.
   */
  replaced(): void {
    if (this.closed || this.phase === "off" || this.phase === "error") return;
    this.wasReplaced = true;
    this.fail(new Error("another voice session started"), "replaced");
  }

  private wasReplaced = false;

  /** The TurnTaker, for tests that wait on it. */
  get turnTaker(): TurnTaker | undefined {
    return this.taker;
  }

  // ── lifecycle ────────────────────────────────────────────────────────

  private async start(replyLang: ReplyLang): Promise<void> {
    // The overlay's choice wins; "auto" from the overlay defers to the settings screen's choice.
    this.replyLang = replyLang !== "auto" ? replyLang : this.deps.settings().replyLang;
    if (this.phase === "loading" || this.phase === "active") return; // already on: reply_lang updated
    const gen = ++this.gen;
    this.phase = "loading";
    const settings = this.deps.settings();
    let worker: VoiceWorker;
    try {
      worker = this.deps.acquireWorker();
    } catch (err) {
      this.fail(err, "worker_unavailable");
      return;
    }
    this.worker = worker;
    this.offWorkerEvents?.();
    this.offWorkerEvents = worker.onEvent((ev) => {
      if (gen !== this.gen) return;
      if (ev.ev === "loading" && this.phase === "loading") this.sendState("loading", ev.model);
      if (ev.ev === "exited" && (this.phase === "active" || this.phase === "loading")) {
        this.fail(new VoiceWorkerError("worker_crashed", "voice worker exited"), "worker_crashed");
      }
    });
    this.sendState("loading", settings.stt);
    const cfg: LoadConfig = { stt: settings.stt, tts: settings.tts };
    try {
      await worker.ensureLoaded(cfg);
    } catch (err) {
      if (gen === this.gen) this.fail(err, "model_load_failed");
      return;
    }
    if (gen !== this.gen || this.closed) return;
    // Start from a clean Silero state: a previous owner may have left frames or state behind.
    await worker.vadReset().catch(() => undefined);
    if (gen !== this.gen || this.closed) return;
    this.taker = new TurnTaker({
      worker,
      now: this.now,
      bargeIn: this.deps.bargeIn ?? true,
      ...(this.deps.newId ? { newId: this.deps.newId } : {}),
      prior: () => this.sessionLang ?? (this.replyLang === "auto" ? "" : this.replyLang),
      events: {
        onState: (s) => this.onTakerState(s),
        onUserTurn: (t) => {
          this.sessionLang ??= t.lang;
          this.deps.send({ type: "user_turn", turn_id: t.turnId, text: t.text, lang: t.lang });
        },
        onRetract: (id) => this.deps.send({ type: "turn_retracted", turn_id: id }),
        onBargeIn: () => {
          this.cancelSpeech();
          this.deps.send({ type: "barge_in" });
        },
        onError: (code, message) => this.fail(new Error(message), code),
        onTurnError: (code, message) => {
          console.error("[voice] turn dropped:", code);
          this.deps.send({ type: "voice_error", code, message });
        },
      },
    });
    this.phase = "active";
    if (this.muted) this.sendState("idle", "muted");
    else this.sendState("listening");
  }

  /** voice_stop / close / error: cancel speech, drop the turn-taker, reset worker VAD state. */
  private stop(): void {
    this.gen++;
    this.cancelSpeech();
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    this.playbackTimer = undefined;
    this.offWorkerEvents?.();
    this.offWorkerEvents = undefined;
    if (this.taker) {
      this.taker.dispose();
      this.taker = undefined;
      // Clear the shared worker's Silero state for the next session (best effort), unless a newer
      // session already owns that state: resetting it would cut that session's turn in half.
      if (!this.wasReplaced && this.worker && !this.worker.exited) this.worker.vadReset().catch(() => undefined);
    }
    this.worker = undefined;
    this.phase = "off";
  }

  private setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.phase !== "active") return;
    if (muted) {
      this.taker?.reset();
      this.sendState("idle", "muted");
    } else {
      this.sendState(this.taker?.state ?? "listening");
    }
  }

  private fail(err: unknown, fallback: string): void {
    const code = err instanceof VoiceWorkerError && err.code !== "worker_error" && err.code !== "worker_timeout" ? err.code : fallback;
    const message = err instanceof Error ? err.message : String(err);
    console.error("[voice] session error:", code, message);
    this.deps.send({ type: "voice_error", code, message });
    this.stop();
    this.phase = "error";
    this.sendState("error", code);
  }

  // ── speech ───────────────────────────────────────────────────────────

  private async speak(turnId: string, text: string): Promise<void> {
    const taker = this.taker;
    const worker = this.worker;
    if (this.phase !== "active" || !taker || !worker) return;
    // Unknown, retracted or interrupted turn: its reply is not spoken (no speak_started is sent).
    if (!taker.beginReply(turnId)) return;
    this.cancelSpeech();
    const lang: SpokenLang = this.replyLang !== "auto" ? this.replyLang : (this.sessionLang ?? detectLang(text));
    const job: SpeechJob = { turnId, cancelled: false, stream: undefined };
    this.speech = job;
    this.deps.send({ type: "speak_started", turn_id: turnId, lang });
    try {
      for (const sentence of speakableSentences(text)) {
        if (job.cancelled) break;
        job.stream = worker.tts(sentence, lang, (pcm) => {
          if (job.cancelled || this.closed) return;
          for (let i = 0; i < pcm.length; i += SPEECH_FRAME_SAMPLES) {
            const part = pcm.subarray(i, i + SPEECH_FRAME_SAMPLES);
            this.deps.sendAudio(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
          }
          taker.addPlayback(pcm.length);
          this.schedulePlaybackTick();
        });
        await job.stream.done;
      }
    } catch (err) {
      if (!job.cancelled && !this.closed) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[voice] tts failed:", message);
        this.deps.send({ type: "voice_error", code: "tts_failed", message });
      }
    } finally {
      if (this.speech === job) this.speech = undefined;
      if (!this.closed) {
        taker.endReply(turnId);
        this.deps.send({ type: "speak_done", turn_id: turnId });
        this.schedulePlaybackTick();
      }
    }
  }

  private cancelSpeech(): void {
    const job = this.speech;
    if (!job) return;
    job.cancelled = true;
    job.stream?.cancel();
    this.speech = undefined;
  }

  /** One timer: wake when playback should be over so the state goes speaking → listening. */
  private schedulePlaybackTick(): void {
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    this.playbackTimer = undefined;
    const taker = this.taker;
    if (!taker || this.closed) return;
    const wait = taker.playbackEndsAt - this.now();
    if (wait <= 0) {
      taker.tick();
      return;
    }
    this.playbackTimer = setTimeout(() => {
      this.playbackTimer = undefined;
      taker.tick();
    }, wait + 1);
  }

  private onTakerState(s: TakerState): void {
    if (this.phase !== "active" || this.muted) return;
    this.sendState(s);
  }

  private sendState(state: VoiceState, detail?: string): void {
    if (this.closed) return;
    this.deps.send(detail === undefined ? { type: "voice_state", state } : { type: "voice_state", state, detail });
  }
}
