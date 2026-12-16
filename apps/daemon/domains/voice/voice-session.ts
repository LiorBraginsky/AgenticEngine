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
  type VoiceTargetName,
} from "@agentic/voice-wire";
import type { ReplyTap, ReplyTextEvent } from "./reply-tap.js";
import type { TraceSink } from "../../src/turn-trace.js";
import { activityLabel, captionText, memoryWriteRound, identifyLang, loadLangStats, MAX_SPOKEN_SENTENCES, ownScriptText, readableBy, SentenceStream, speakableSentences } from "./text.js";
import { TurnTaker, type TakerState } from "./turn-taker.js";
import { TurnGate } from "./continuation.js";
import { bytesToPcm, VoiceWorkerError, type LoadConfig, type TtsStream, type VoiceWorker } from "./worker-host.js";

/** Voice model choice. A settings store will supply it later; until then DEFAULT_VOICE_SETTINGS. */
export interface VoiceSettings {
  stt: string;
  tts: { uk: string; en: string; ru: string };
  replyLang: ReplyLang;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  stt: "parakeet-tdt-0.6b-v3-uk",
  tts: { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" }, // settings catalog defaultTtsLanguages()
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
  /** The brain's reply text while it streams (turn_link): speech starts at the first sentence. */
  replies?: ReplyTap;
  /** Interim transcripts while the user talks (captions). Off unless the daemon turns it on. */
  interim?: boolean;
  /** Claude Code bridge (spec claude-code-voice-bridge): where turns go in "claude_code" mode. */
  bridge?: BridgeLink;
  /** Who-handled-each-turn trace: which model heard a turn, which voice spoke the reply. */
  trace?: TraceSink;
  /** The voice speaking `lang` in place of `model` (it failed to load), if any. */
  fallbackFor?: (lang: string, model: string) => string | undefined;
}

/** What a voice session needs from the Claude Code bridge. */
export interface BridgeLink {
  readonly connected: boolean;
  /** Why a turn cannot be forwarded, said to the user. */
  readonly unavailableReason?: string | undefined;
  /**
   * A spoken turn while Claude Code waits for a yes/no (spec claude-code-voice-approvals): true
   * when the turn was taken as that answer and must not go to Claude Code.
   */
  consumeAnswer?(text: string, startedAt: number): boolean;
  /** A permission question waits for the user's yes/no: Engine's own replies stay quiet. */
  questionWaiting?(): boolean;
  /** Sends what the user said to Claude Code. false: no session is connected. */
  forward(text: string): boolean;
}

/** Speech that Claude Code asked for has turn ids with this prefix (never a TurnTaker id). */
export const BRIDGE_SPEECH_PREFIX = "cc-";
/** Announcements queued behind the one being spoken, in sentences. */
export const MAX_QUEUED_ANNOUNCE_SENTENCES = 9;

type Phase = "off" | "loading" | "active" | "error";

/**
 * One spoken reply. Sentences are queued as they become known (streamed reply text, then the
 * final `speak`); a single pump speaks them in order. `ended`: no more sentences will come.
 */
type SpeechJob = {
  turnId: string;
  cancelled: boolean;
  stream: TtsStream | undefined;
  queue: string[];
  /** Every sentence queued so far (spoken or waiting), to skip repeats from the final text. */
  said: string[];
  ended: boolean;
  wake: (() => void) | undefined;
  /** Called once when the job ends: when its audio stops playing, or undefined if it was cut. */
  onHeard?: ((heardAt: number | undefined) => void) | undefined;
  /** Said alone (a question): nothing may be queued into it or start over it. */
  exclusive?: boolean;
  /**
   * Speak first: the job is voiced by its own text's script when that differs from the conversation's (identifyLang).
   * Nothing is queued into such a job: a later announcement (a Claude Code report) cuts it and starts in its own voice.
   * The card stays on screen, and the cut sentence is reported as not heard (onHeard undefined).
   */
  langFromText?: string;
};

export type AnnounceResult = { spoken: true } | { spoken: false; reason: string };
/** Options for announce (spec claude-code-voice-approvals). */
export interface AnnounceOptions {
  /** Speak this alone: cut whatever is being said, never queue behind it. */
  exclusive?: boolean;
  /** When the whole text finished playing (wall ms), or undefined when it was cut or failed. */
  onHeard?: (heardAt: number | undefined) => void;
  /**
   * Speak only into silence: refused (reason "busy") while anything is said, a reply is on its
   * way, or the user is talking. The caller tries again later (spec engine-claude-code-tool).
   */
  polite?: boolean;
  /** Refused (reason "muted") while the mic is muted: the user could not talk over it (speak first). */
  requireUnmuted?: boolean;
  /**
   * Voice the text in the language it is written in, not the conversation's: a speak-first
   * sentence is a ritual's or reminder's own text (or a fixed English line), and a per-language
   * voice (one voice per language) cannot read another language.
   */
  langFromText?: boolean;
}

/** announce()'s refusal reason when a polite text has to wait. */
export const ANNOUNCE_BUSY = "busy";

/** A turn's streamed reply text, before (and while) it is spoken. */
type ReplyLink = { turnId: string; clientSessionId: string; splitter: SentenceStream; unsubscribe: () => void; dead: boolean };

export class VoiceSession {
  private readonly deps: VoiceSessionDeps;
  private readonly now: () => number;
  private phase: Phase = "off";
  /** Bumped by stop/close: async work from an older start is dropped. */
  private gen = 0;
  private muted = false;
  private replyLang: ReplyLang = "auto";
  /** The voice asked for per language at the last load (for the turn trace). */
  private ttsByLang: LoadConfig["tts"] | undefined;
  /**
   * The languages this conversation has been in (heard or answered in), the current one first, then the latest. The
   * current one (sessionLang) is the language the user speaks right now: the last turn heard. It is never fixed for the
   * session (the user may switch at any turn). The reply to a turn, in the same script, corrects it (an STT without
   * language id only guesses); a sentence in another script never does. These settle a text that does not tell its own
   * language (identifyLang), and the current one nudges STT.
   */
  private langs: SpokenLang[] = [];
  private worker: VoiceWorker | undefined;
  private offWorkerEvents: (() => void) | undefined;
  private taker: TurnTaker | undefined;
  private speech: SpeechJob | undefined;
  private link: ReplyLink | undefined;
  private playbackTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** Who answers finished turns on this socket (voice_target). */
  private target: VoiceTargetName = "engine";
  private announceSeq = 0;
  /**
   * The spoken turn whose brain called end_conversation (spec voice-end-conversation): when that
   * turn's reply has been said, send voice_end and stop listening. Cleared when the user talks
   * over it, a new turn starts or the turn is retracted: they are not done after all.
   */
  private endTurnId: string | undefined;
  readonly gate = new TurnGate(() => this.taker, () => this.now()); // continuation.ts, hub.turnKept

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
        this.stop("stopped by the app");
        this.sendState("idle");
        return;
      case "mute":
        this.setMuted(msg.muted);
        return;
      case "turn_link":
        this.gate.link(msg.turn_id, msg.client_session_id);
        this.linkReply(msg.turn_id, msg.client_session_id);
        return;
      case "speak":
        this.speakFinal(msg.turn_id, msg.text);
        return;
      case "voice_target":
        this.target = msg.target;
        this.sendBridgeStatus();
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

  /** Socket closed (or voice switched off): cancel everything. Safe to call twice. */
  close(why = "socket closed"): void {
    if (this.closed) return;
    this.stop(why);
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

  /**
   * The brain's end_conversation tool (spec voice-end-conversation): end this session once the
   * reply of the spoken turn linked to that brain session (turn_link) has been said. false when no
   * live turn of this session is linked to it: a typed turn, a retracted or superseded turn.
   */
  endAfterReply(clientSessionId: string): boolean {
    const link = this.link;
    if (!this.canSpeak || !link || link.dead || link.clientSessionId !== clientSessionId) return false;
    this.endTurnId = link.turnId;
    return true;
  }

  /** Says goodbye on the wire and stops listening; the overlay ends voice when the audio has played. */
  private endNow(): void {
    this.endTurnId = undefined;
    if (this.closed || this.phase !== "active") return;
    this.deps.send({ type: "voice_end", reason: "user_asked" });
    this.stop("voice_end: the user asked to end");
  }

  /** The Claude Code bridge connected or went away: tell the overlay. */
  bridgeChanged(): void {
    this.sendBridgeStatus();
  }

  private get sessionLang(): SpokenLang | undefined {
    return this.langs[0];
  }

  private set sessionLang(lang: SpokenLang) {
    this.langs = [lang, ...this.langs.filter((l) => l !== lang)];
  }

  /** The language this session speaks in: the reply language, else the user's current one. */
  get spokenLang(): SpokenLang | undefined {
    return this.replyLang !== "auto" ? this.replyLang : this.sessionLang;
  }

  /** The user muted the mic: barge-in cannot stop speech, so Engine must not speak first. */
  get isMuted(): boolean {
    return this.muted;
  }

  /** True while this session can speak (models loaded, not stopped). */
  get canSpeak(): boolean {
    return this.phase === "active" && !this.closed;
  }

  /**
   * Speak text that is not the reply to a turn: Claude Code's `speak` (spec claude-code-voice-bridge). Barge-in and
   * captions work as for a reply. Text that arrives while an earlier announcement is still being spoken is queued after
   * it (a speak-first sentence, `langFromText`, is cut instead, so the text keeps its own voice); a brain reply in
   * progress is cut (in Claude Code mode the brain gets no turns, so that only happens right after a switch).
   */
  announce(text: string, opts: AnnounceOptions = {}): AnnounceResult {
    if (this.closed || this.phase !== "active" || !this.taker || !this.worker) {
      return { spoken: false, reason: "Engine voice is not on (no open voice session)" };
    }
    const sentences = speakableSentences(text).slice(0, MAX_SPOKEN_SENTENCES);
    if (sentences.length === 0) return { spoken: false, reason: "nothing speakable in the text" };
    if (opts.requireUnmuted && this.muted) return { spoken: false, reason: "muted" };
    if (opts.polite && (this.speech || this.link || this.taker.state !== "listening")) return { spoken: false, reason: ANNOUNCE_BUSY };
    const current = this.speech;
    if (!opts.exclusive && ((current?.exclusive && !current.cancelled) || this.deps.bridge?.questionWaiting?.())) {
      // A question is being asked or waits for its spoken yes/no (voice approvals): nothing else
      // is said, or the user's reply to it would be taken as the answer (as startJob does).
      return { spoken: false, reason: "Engine is asking the user a question" };
    }
    if (!opts.exclusive && current && current.turnId.startsWith(BRIDGE_SPEECH_PREFIX) && !current.cancelled && current.langFromText === undefined) {
      // Still speaking an earlier announcement: queue after it (its pump drains the queue).
      if (current.queue.length >= MAX_QUEUED_ANNOUNCE_SENTENCES) return { spoken: false, reason: "Engine is still speaking; too much queued" };
      current.queue.push(...sentences);
      current.said.push(...sentences);
      current.wake?.();
      return { spoken: true };
    }
    this.cancelSpeech();
    const turnId = `${BRIDGE_SPEECH_PREFIX}${++this.announceSeq}`;
    const job: SpeechJob = {
      turnId,
      cancelled: false,
      stream: undefined,
      queue: [],
      said: [],
      ended: false,
      wake: undefined,
      onHeard: opts.onHeard,
      exclusive: opts.exclusive === true,
    };
    if (opts.langFromText) job.langFromText = sentences.join(" ");
    this.speech = job;
    this.enqueue(job, sentences);
    job.ended = true;
    void this.pump(job, this.taker, this.worker);
    return { spoken: true };
  }

  private sendBridgeStatus(): void {
    if (this.closed) return;
    this.deps.send({ type: "bridge_status", target: this.target, connected: this.deps.bridge?.connected ?? false });
  }

  /** Claude Code mode: the finished turn goes to the bridge, never to the brain. */
  private toBridge(turnId: string, text: string): void {
    this.deps.send({ type: "bridge_turn", turn_id: turnId, text: captionText(text) });
    // The turn is answered elsewhere and maybe much later: back to listening now. Claude's answer is spoken through
    // announce(); a pause mid-sentence makes two messages, which Claude reads together when it is busy.
    this.taker?.endReply(turnId);
    if (!this.deps.bridge?.forward(text)) {
      this.deps.send({
        type: "voice_error",
        code: "bridge_not_connected",
        message: this.deps.bridge?.unavailableReason ?? "Claude Code could not be reached.",
      });
    }
  }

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
    this.ttsByLang = settings.tts;
    try {
      await Promise.all([worker.ensureLoaded(cfg), loadLangStats()]);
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
      interim: this.deps.interim ?? false,
      ...(this.deps.newId ? { newId: this.deps.newId } : {}),
      prior: () => this.sessionLang ?? (this.replyLang === "auto" ? "" : this.replyLang),
      langOf: (text) => identifyLang(text, this.langs),
      events: {
        onState: (s) => this.onTakerState(s),
        onUserTurn: (t) => {
          this.endTurnId = undefined; // a new turn: the user is still talking
          this.sessionLang = t.lang; // the user may have switched language: follow them
          this.deps.trace?.record({ kind: "heard", stt: cfg.stt, lang: t.lang });
          // A permission question for Claude Code may be waiting in any mode (Engine's brain starts Claude Code
          // too): its answer is taken first and never sent on. Acted on at once, it can no longer be continued.
          const answer = this.deps.bridge?.consumeAnswer?.(t.text, t.startedAt) ?? false;
          if (answer || this.target === "claude_code") this.taker?.window.keep(t.turnId);
          if (answer) return this.taker?.endReply(t.turnId);
          if (this.target === "claude_code") {
            this.deps.trace?.record({ kind: "routed", to: "claude-code" });
            this.toBridge(t.turnId, t.text);
          }
          else this.deps.send({ type: "user_turn", turn_id: t.turnId, text: t.text, lang: t.lang });
        },
        onRetract: (id) => {
          this.endTurnId = undefined; // the user kept talking: the merged turn decides again
          // A retracted turn is never spoken: stop following its reply (no activity, no speech).
          if (this.link?.turnId === id) this.unlink();
          this.deps.send({ type: "turn_retracted", turn_id: id });
          // Its reply had started: stop it, and the overlay drops what it still holds.
          if (this.speech?.turnId === id) { this.cancelSpeech(); this.deps.send({ type: "barge_in" }); }
        },
        onPartial: (text) => {
          if (!this.muted) this.deps.send({ type: "user_partial", text: captionText(text) });
        },
        onBargeIn: () => {
          this.endTurnId = undefined; // talked over the goodbye: keep the conversation
          this.cancelSpeech();
          this.unlink();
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
    // One line per session start and end (no content): first-run problems are diagnosed from the log.
    console.log(`[voice] session started (stt ${settings.stt}${this.muted ? ", muted" : ""})`);
    if (this.muted) this.sendState("idle", "muted");
    else this.sendState("listening");
  }

  /** voice_stop / close / error: cancel speech, drop the turn-taker, reset worker VAD state. */
  private stop(why: string): void {
    // Only a session that was starting or on: a stop on an idle socket says nothing.
    if (this.phase === "loading" || this.phase === "active") console.log(`[voice] session ended (${why})`);
    this.gen++;
    this.endTurnId = undefined;
    // Off before speech is cancelled: a listener told "cut" (voice approvals re-asking) must not
    // start new speech on this stopping session.
    this.phase = "off";
    this.cancelSpeech();
    this.unlink();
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
    this.gate.settleAll(); // nobody can go on with a turn now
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
    this.stop(`error ${code}`);
    this.phase = "error";
    this.sendState("error", code);
  }

  // ── speech ───────────────────────────────────────────────────────────

  /**
   * The overlay sent this turn's brain session to the daemon: follow its reply text and start
   * speaking at the first finished sentence. A newer link replaces an older one.
   */
  private linkReply(turnId: string, clientSessionId: string): void {
    const replies = this.deps.replies;
    if (!replies || this.phase !== "active" || this.taker?.window.fate(turnId) === "retracted") return;
    this.unlink();
    const link: ReplyLink = { turnId, clientSessionId, splitter: new SentenceStream(), unsubscribe: () => undefined, dead: false };
    this.link = link;
    link.unsubscribe = replies.subscribe(clientSessionId, (ev) => this.onReplyText(link, ev));
  }

  private onReplyText(link: ReplyLink, ev: ReplyTextEvent): void {
    if (link.dead || this.link !== link) return;
    if (ev.type === "round_end" && ev.toolUse && ev.tools && ev.tools.length > 0 && this.speech?.turnId !== link.turnId) {
      // Thinking, not speaking yet: say what it is doing.
      this.deps.send({ type: "activity", turn_id: link.turnId, label: activityLabel(ev.tools) });
    }
    let sentences: string[] = [];
    if (ev.type === "delta") sentences = link.splitter.push(ev.text);
    else if (ev.type === "round_end" && ev.toolUse && memoryWriteRound(ev.tools ?? [])) link.splitter.dropRound();
    else if (ev.type === "round_end") sentences = link.splitter.endRound();
    if (ev.type === "done") {
      this.unlink(); // the final `speak` ends the job
      return;
    }
    if (sentences.length === 0) return;
    const job = this.speech?.turnId === link.turnId ? this.speech : this.startJob(link.turnId);
    if (!job) {
      this.unlink(); // retracted or superseded: this reply is never spoken
      return;
    }
    this.enqueue(job, sentences);
  }

  private unlink(): void {
    const link = this.link;
    if (!link) return;
    link.dead = true;
    link.unsubscribe();
    this.link = undefined;
  }

  /** The whole reply (overlay `speak`): speak what the stream has not said yet, then finish. */
  private speakFinal(turnId: string, text: string): void {
    if (this.link?.turnId === turnId) this.unlink();
    let job: SpeechJob | undefined = this.speech?.turnId === turnId ? this.speech : undefined;
    if (!job) {
      job = this.startJob(turnId);
      if (!job) {
        // Not spoken (a permission question waits for a yes/no): voice must stay on to hear the
        // answer, so the end is dropped; the user can say goodbye again.
        if (this.endTurnId === turnId) this.endTurnId = undefined;
        return;
      }
    }
    const room = MAX_SPOKEN_SENTENCES - job.said.length;
    // Compare letters and digits only: the stream and the final text can differ in markup.
    const said = new Set(job.said.map(speechKey));
    const rest = speakableSentences(text).filter((s) => !said.has(speechKey(s)));
    this.enqueue(job, rest.slice(0, Math.max(0, room)));
    job.ended = true;
    job.wake?.();
  }

  /** Starts speaking a turn's reply, or undefined if that turn may not speak (unknown, retracted, interrupted). */
  private startJob(turnId: string): SpeechJob | undefined {
    const taker = this.taker;
    const worker = this.worker;
    if (this.phase !== "active" || !taker || !worker) return undefined;
    if ((this.speech?.exclusive && !this.speech.cancelled) || this.deps.bridge?.questionWaiting?.()) {
      // A permission question is being asked or waits for its answer: the reply neither cuts it
      // nor talks right before the user's yes/no (its text is still shown).
      taker.endReply(turnId);
      return undefined;
    }
    if (!taker.beginReply(turnId)) return undefined;
    this.cancelSpeech();
    const job: SpeechJob = { turnId, cancelled: false, stream: undefined, queue: [], said: [], ended: false, wake: undefined };
    this.speech = job;
    void this.pump(job, taker, worker);
    return job;
  }

  private enqueue(job: SpeechJob, sentences: string[]): void {
    if (job.cancelled || job.ended || sentences.length === 0) return;
    job.queue.push(...sentences);
    job.said.push(...sentences);
    job.wake?.();
  }

  private async pump(job: SpeechJob, taker: TurnTaker, worker: VoiceWorker): Promise<void> {
    let lang: SpokenLang | undefined;
    let traced: SpokenLang | undefined;
    let ttsFailed = false;
    try {
      for (;;) {
        while (job.queue.length === 0 && !job.ended && !job.cancelled) {
          await new Promise<void>((r) => (job.wake = r));
          job.wake = undefined;
        }
        if (job.cancelled) break;
        const sentence = job.queue.shift();
        if (sentence === undefined) break; // ended and drained
        const first = lang === undefined;
        lang = this.voiceLang(job, sentence, lang);
        if (first) this.deps.send({ type: "speak_started", turn_id: job.turnId, lang });
        // Before this sentence's first audio frame: the overlay shows it when that audio plays.
        this.deps.send({ type: "speak_text", turn_id: job.turnId, text: captionText(sentence) });
        const voice = lang;
        job.stream = worker.tts(sentence, voice, (pcm) => {
          if (job.cancelled || this.closed) return;
          if (traced !== voice) {
            // One line per voice that speaks in this reply, written at its first audio: the trace
            // says what was heard, not what was about to be tried.
            traced = voice;
            const tts = this.ttsByLang?.[voice];
            if (tts) {
              const fallback = this.deps.fallbackFor?.(voice, tts);
              this.deps.trace?.record({ kind: "spoke", tts, lang: voice, ...(fallback ? { fallback } : {}) });
            }
          }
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
      ttsFailed = true;
      if (!job.cancelled && !this.closed) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[voice] tts failed:", message);
        const tts = lang ? this.ttsByLang?.[lang] : undefined;
        const what = traced === undefined ? "reply not spoken" : "reply cut short";
        this.deps.trace?.record({ kind: "voice-warning", message: `${what}: speech with ${tts ?? "the voice"} failed (lang ${lang ?? "?"})` });
        this.deps.send({ type: "voice_error", code: "tts_failed", message });
      }
    } finally {
      const cut = job.cancelled; // stopped before its end by something else (not a TTS error)
      const failed = cut || ttsFailed;
      job.cancelled = true; // a late sentence for a failed job is dropped
      heard(job, failed ? undefined : Math.max(this.now(), taker.playbackEndsAt));
      if (this.speech === job) this.speech = undefined;
      if (!this.closed) {
        taker.endReply(job.turnId);
        this.deps.send({ type: "speak_done", turn_id: job.turnId });
        this.schedulePlaybackTick();
        if (this.endTurnId === job.turnId) {
          // End only when the goodbye was said to the end (its last frame is sent; a TTS error
          // still ends: the user asked). Cut by something else (a permission question, an
          // announcement), voice stays on, above all so a question can be answered by voice.
          if (!cut && !this.deps.bridge?.questionWaiting?.()) this.endNow();
          else this.endTurnId = undefined;
        }
      }
    }
  }

  /**
   * The voice for one sentence. A fixed reply language is always that voice. On auto the voice follows the text being
   * spoken, sentence by sentence: each voice reads one language, so the text decides (identifyLang). Where the text
   * does not tell, the user's language settles it, else the previous sentence's, else one the conversation was in
   * before. A speak-first line (langFromText) is one text with one voice.
   */
  private voiceLang(job: SpeechJob, sentence: string, previous: SpokenLang | undefined): SpokenLang {
    const fixed = this.replyLang !== "auto" ? this.replyLang : undefined;
    if (job.langFromText !== undefined) return previous ?? identifyLang(job.langFromText, fixed ? [fixed] : this.langs);
    if (fixed) return fixed;
    const user = this.sessionLang;
    const lang = identifyLang(sentence, [user, previous, ...this.langs]);
    // The reply to a turn, in the script of the user's language, tells that language better than
    // a guess from the transcript. Another script (an English sentence in a Ukrainian
    // conversation) and announcements (not an answer to the user) change nothing.
    if (user !== undefined && !job.turnId.startsWith(BRIDGE_SPEECH_PREFIX)) {
      if (readableBy(ownScriptText(sentence), user)) this.sessionLang = lang;
      else if (lang !== user) this.langs = [user, lang, ...this.langs.filter((l) => l !== user && l !== lang)]; // answered in it: next after the user's
    }
    return lang;
  }

  private cancelSpeech(): void {
    const job = this.speech;
    if (!job) return;
    // A cancelled reply must not restart from later streamed text.
    if (this.link?.turnId === job.turnId) this.unlink();
    job.cancelled = true;
    job.stream?.cancel();
    job.wake?.();
    this.speech = undefined;
    // Last: the listener may start new speech (a re-asked question), which must stay current.
    heard(job, undefined);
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

/** Reports a job's end once. */
function heard(job: SpeechJob, at: number | undefined): void {
  const fn = job.onHeard;
  job.onHeard = undefined;
  fn?.(at);
}

/** A sentence's identity for dedupe: lower-case letters and digits, nothing else. */
function speechKey(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
