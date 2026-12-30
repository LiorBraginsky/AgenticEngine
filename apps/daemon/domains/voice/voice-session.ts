import { DEFAULT_STT } from "@agentic/contracts";
import { background } from "@agentic/kernel";
import {
  ASKED_TURN,
  parseClientMessage,
  type ReplyLang,
  SpokenLang,
  type VoiceState,
} from "@agentic/voice-wire";
import type { ReplyTextEvent } from "./reply-tap.js";
import { activityLabel, awaitsLang, captionText, hasLetters, memoryWriteRound, identifyLang, loadLangStats, MAX_SPOKEN_SENTENCES, notYetSpoken, openingLang, SentenceStream, speakableSentences } from "./text.js";
import { addPieces, ANNOUNCE_BUSY, heard, newJob, sendInFrames, type AnnounceOptions, type AnnounceResult, type SpeechJob } from "./speech-job.js";
import { TurnTaker, type TakerState } from "./turn-taker.js";
import { loadConfigOf, withSpeakersOf, type VoiceSessionDeps, type VoiceSettings } from "./session-deps.js";
import { speakerFor, voiceOf, voicesAhead, type Talk } from "./leading-voice.js";
import { Played } from "./played.js";
import { shortWords } from "./short-words.js";
import { ConversationLanguage, type TurnLanguage } from "./conversation-language.js";
import { TurnGate } from "./continuation.js";
import { BridgeTalk } from "./bridge-talk.js";
import { PlaybackTick } from "./playback-tick.js";
import { answerTurn, type SpokenTurnPath } from "./spoken-turn.js";
import { OtherVoices } from "./other-voices.js";
import { silenceMs, SilenceTimer, type TalkActivity } from "./silence.js";
import { bytesToPcm, VoiceWorkerError, type LoadConfig, type VoiceWorker } from "./worker-host.js";

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  stt: DEFAULT_STT,
  tts: { ...(Object.fromEntries(SpokenLang.options.map((l) => [l, "macos-say"])) as Record<SpokenLang, string>), en: "kokoro-en" },
  replyLang: "auto",
};

const MAX_SKIPPED_CHARS = 4_000;
export const MAX_MIC_FRAME_BYTES = 64 * 1024;

export const BRIDGE_SPEECH_PREFIX = "cc-";
export const MAX_QUEUED_ANNOUNCE_SENTENCES = 9;

type Phase = "off" | "loading" | "active" | "error";

type ReplyLink = { turnId: string; clientSessionId: string; splitter: SentenceStream; unsubscribe: () => void; dead: boolean };

export class VoiceSession {
  private readonly deps: VoiceSessionDeps;
  private readonly now: () => number;
  private phase: Phase = "off";
  private gen = 0;
  private muted = false;
  private replyLang: ReplyLang = "auto";
  private cfg: LoadConfig = { stt: DEFAULT_STT, tts: {} };
  private readonly language = new ConversationLanguage();
  private worker: VoiceWorker | undefined;
  private offWorkerEvents: (() => void) | undefined;
  private taker: TurnTaker | undefined;
  private others: OtherVoices | undefined;
  private speech: SpeechJob | undefined;
  private link: ReplyLink | undefined;
  private readonly playback: PlaybackTick;
  private closed = false;
  private readonly bridge: BridgeTalk;
  private announceSeq = 0;
  private endTurnId: string | undefined;
  private awaitsReply: string | undefined;
  private readonly silence: SilenceTimer;
  private readonly played = new Played(() => this.now());
  readonly gate = new TurnGate(() => this.taker, () => this.now(), (at) => this.deps.onLeft?.(at));

  constructor(deps: VoiceSessionDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.playback = new PlaybackTick(this.now);
    this.bridge = new BridgeTalk(deps, "Claude Code could not be reached.");
    this.silence = new SilenceTimer({
      now: this.now,
      activity: () => this.activity(),
      quietMs: () => silenceMs(this.deps.settings().silenceMinutes),
      onSilence: () => this.endNow("silence"),
    });
  }

  private activity(): TalkActivity {
    const state = this.taker?.state;
    const speech = this.speech;
    if (speech?.stream || speech?.queue.length || this.now() < (this.taker?.playbackEndsAt ?? 0)) return "talking";
    if (state === "hearing") return this.others?.known.state === "ready" ? "unknown-voice" : "talking";
    const bridge = this.deps.bridge;
    return speech || this.bridge.awaits || this.awaitsReply !== undefined || this.link || state === "thinking" || bridge?.questionWaiting?.() || bridge?.working?.() ? "waiting" : "quiet";
  }

  handleText(raw: string): void {
    if (this.closed) return;
    const msg = parseClientMessage(raw);
    if (!msg) return;
    switch (msg.type) {
      case "voice_start":
        background(this.start(msg.reply_lang), "voice");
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
        this.deps.onLinked?.(msg.client_session_id, msg.turn_id);
        this.linkReply(msg.turn_id, msg.client_session_id);
        return;
      case "speak":
        this.speakFinal(msg.turn_id, msg.text);
        return;
      case "voice_target":
        this.bridge.turnTo(msg.target);
        return;
      case "answer_skipped":
        if (this.others) background(this.others.answerSkipped(msg.turn_id), "voice");
        return;
      case "playback_stopped":
        this.cancelSpeech();
        this.taker?.stopPlayback();
        this.schedulePlaybackTick();
        return;
      case "playback_report":
        this.deps.trace?.record({
          kind: "played", ms: msg.played_ms, gaps: msg.gaps, gapMs: msg.gap_ms, stalls: msg.stalls, stallMs: msg.stall_ms,
          pageLateMs: msg.page_late_ms, sampleRate: msg.sample_rate, mic: msg.mic,
        });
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

  close(why = "socket closed"): void {
    if (this.closed) return;
    this.stop(why);
    this.closed = true;
  }

  replaced(): void {
    if (this.closed || this.phase === "off" || this.phase === "error") return;
    this.wasReplaced = true;
    this.fail(new Error("another voice session started"), "replaced");
  }

  private wasReplaced = false;

  endAfterReply(clientSessionId: string): boolean {
    const link = this.link;
    if (!this.canSpeak || !link || link.dead || link.clientSessionId !== clientSessionId) return false;
    this.endTurnId = link.turnId;
    return true;
  }

  private endNow(reason: "user_asked" | "silence"): void {
    this.endTurnId = undefined;
    if (this.closed || this.phase !== "active") return;
    this.deps.send({ type: "voice_end", reason });
    this.stop(`voice_end: ${reason}`);
  }

  bridgeChanged(): void {
    if (!this.closed) this.bridge.sendStatus();
  }

  get spokenLang(): SpokenLang | undefined {
    return this.replyLang !== "auto" ? this.replyLang : this.language.current;
  }

  languageOf(clientSessionId: string): TurnLanguage | undefined {
    return this.replyLang === "auto" && this.link?.clientSessionId === clientSessionId ? this.language.ofTurn(this.link.turnId) : undefined;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get canSpeak(): boolean {
    return this.phase === "active" && !this.closed;
  }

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
      return { spoken: false, reason: "Engine is asking the user a question" };
    }
    if (!opts.exclusive && current && current.turnId.startsWith(BRIDGE_SPEECH_PREFIX) && !current.cancelled && current.langFromText === undefined) {
      if (current.queue.length >= MAX_QUEUED_ANNOUNCE_SENTENCES) return { spoken: false, reason: "Engine is still speaking; too much queued" };
      addPieces(current, sentences);
      current.wake?.();
      return { spoken: true };
    }
    this.cancelSpeech();
    const turnId = `${BRIDGE_SPEECH_PREFIX}${++this.announceSeq}`;
    const job = newJob(turnId, { onHeard: this.played.follow(opts), exclusive: opts.exclusive === true });
    if (opts.langFromText) job.langFromText = sentences.join(" ");
    this.speech = job;
    this.enqueue(job, sentences);
    job.ended = true;
    background(this.pump(job, this.taker, this.worker), "voice");
    return { spoken: true };
  }

  get turnTaker(): TurnTaker | undefined { return this.taker; }
  private get added(): readonly SpokenLang[] { return this.cfg.added ?? []; }
  keepingSpeakers(next: LoadConfig): LoadConfig { return this.phase === "active" || this.phase === "loading" ? withSpeakersOf(this.cfg, next) : next; }
  languagesChanged(): void { this.cfg = this.keepingSpeakers(loadConfigOf(this.deps.settings())); }

  private async start(replyLang: ReplyLang): Promise<void> {
    this.replyLang = replyLang !== "auto" ? replyLang : this.deps.settings().replyLang;
    if (this.phase === "loading" || this.phase === "active") return;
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
    this.sendState("loading", settings.cloudHears ? undefined : settings.stt);
    const cfg = this.cfg = loadConfigOf(settings);
    const expected = this.replyLang !== "auto" ? this.replyLang : this.deps.expectedLang?.();
    if (expected !== undefined) cfg.speakFirst = voicesAhead(expected, this.talk, worker);
    try {
      await Promise.all([worker.ensureLoaded(cfg), loadLangStats()]);
    } catch (err) {
      if (gen === this.gen) this.fail(err, "model_load_failed");
      return;
    }
    if (gen !== this.gen || this.closed) return;
    await worker.vadReset().catch(() => undefined);
    if (gen !== this.gen || this.closed) return;
    const path: SpokenTurnPath = {
      deps: this.deps,
      bridge: this.bridge,
      gate: this.gate,
      language: this.language,
      silence: this.silence,
      taker: () => this.taker,
      spokenLang: (heard) => this.spokenLang ?? heard,
      warm: (lang) => {
        for (const ahead of voicesAhead(lang, this.talk, worker)) worker.warm?.(ahead);
      },
      hearsWith: (lang) => worker.hearsWith?.() ?? this.cfg.listen?.[lang] ?? this.cfg.stt,
      awaitReply: (turnId) => (this.awaitsReply = turnId),
      forward: (turnId, text) => {
        this.deps.trace?.record({ kind: "routed", to: "claude-code" });
        this.bridge.forward(turnId, text, () => this.taker?.endReply(turnId));
      },
    };
    const others = (this.others = new OtherVoices({
      taker: () => this.taker,
      model: () => this.deps.brain?.(),
      now: this.now,
      toEngine: () => this.bridge.target === "engine",
      questionWaiting: () => this.deps.bridge?.questionWaiting?.() ?? false,
      answer: (turn) => {
        this.endTurnId = undefined;
        answerTurn(turn, path, "no-consent");
      },
    }));
    this.taker = new TurnTaker({
      worker,
      known: others.known,
      now: this.now,
      bargeIn: this.deps.bargeIn ?? true,
      interim: this.deps.interim ?? false,
      ...(this.deps.newId ? { newId: this.deps.newId } : {}),
      prior: () => this.language.current ?? (this.replyLang === "auto" ? "" : this.replyLang),
      langOf: (text) => identifyLang(text, [...this.language.known, ...this.added]),
      events: {
        onState: (s) => this.onTakerState(s),
        ...shortWords(this.deps.card, this.deps.trace, () => this.bridge.target === "engine" && !this.deps.bridge?.questionWaiting?.()),
        onUserTurn: (turn, voice) => {
          this.endTurnId = undefined;
          others.answered(turn, voice, answerTurn(turn, path, "may-consent") === "said");
        },
        onOtherVoice: (turn, voice) => background(others.heard(turn, voice), "voice"),
        onSkipped: (turn) => {
          if (this.muted) return;
          others.skipped(turn);
          this.deps.send({ type: "turn_skipped", turn_id: turn.turnId, text: turn.text.slice(0, MAX_SKIPPED_CHARS) });
        },
        onRetract: (id) => {
          others.takenBack(id);
          this.language.retracted(id);
          this.endTurnId = undefined;
          if (this.awaitsReply === id) this.awaitsReply = undefined;
          if (this.link?.turnId === id) this.unlink();
          this.deps.send({ type: "turn_retracted", turn_id: id });
          if (this.speech?.turnId === id) { this.cancelSpeech(); this.deps.send({ type: "barge_in" }); }
        },
        onPartial: (text, draft) => {
          if (this.muted) return;
          const shown = captionText(text);
          this.deps.send({ type: "user_partial", text: shown, ...(draft > 0 ? { draft_chars: Math.min(draft, shown.length) } : {}) });
        },
        onBargeIn: () => {
          this.endTurnId = undefined;
          this.cancelSpeech();
          this.unlink();
          this.deps.send({ type: "barge_in" });
        },
        onDuck: (on) => this.deps.send({ type: "duck", on }),
        onError: (code, message) => this.fail(new Error(message), code),
        onTurnError: (code, message) => {
          console.error("[voice] turn dropped:", code);
          this.deps.send({ type: "voice_error", code, message });
        },
      },
    });
    if (this.replyLang === "auto") this.language.goOnFrom(this.deps.lastReplies?.() ?? [], this.added);
    this.phase = "active";
    console.log(`[voice] session started (stt ${worker.hearsWith?.() ?? settings.stt}${this.muted ? ", muted" : ""})`);
    if (this.muted) this.sendState("idle", "muted");
    else {
      this.silence.restart();
      this.sendState("listening");
    }
  }

  private stop(why: string): void {
    if (this.phase === "loading" || this.phase === "active") console.log(`[voice] session ended (${why})`);
    this.gen++;
    this.endTurnId = undefined;
    this.bridge.awaits = false;
    this.awaitsReply = undefined;
    this.silence.stop();
    this.phase = "off";
    this.cancelSpeech();
    this.unlink();
    this.playback.stop();
    this.offWorkerEvents?.();
    this.offWorkerEvents = undefined;
    this.others?.close();
    this.others = undefined;
    if (this.taker) {
      this.taker.dispose();
      this.taker = undefined;
      if (!this.wasReplaced && this.worker && !this.worker.exited) this.worker.vadReset().catch(() => undefined);
    }
    this.worker = undefined;
    this.phase = "off";
    this.gate.settleAll();
  }

  private setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.phase !== "active") return;
    if (muted) {
      this.others?.forgetSkipped();
      this.silence.stop();
      this.taker?.reset();
      this.sendState("idle", "muted");
    } else {
      this.silence.restart(this.taker?.playbackEndsAt);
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

  private linkReply(turnId: string, clientSessionId: string): void {
    if (turnId.startsWith(ASKED_TURN)) this.taker?.openTurn(turnId);
    const replies = this.deps.replies;
    if (!replies || this.phase !== "active" || this.taker?.window.fate(turnId) === "retracted") return;
    this.unlink();
    const known = () => [...this.language.known, ...this.added];
    const unclear = (opening: string, next: string) => this.replyLang === "auto" && awaitsLang(opening, next, known());
    const early = (opening: string) => this.replyLang !== "auto" || (!unclear(opening, "") && identifyLang(opening, known()) === this.language.current);
    const link: ReplyLink = this.link = { turnId, clientSessionId, splitter: new SentenceStream(unclear, early), unsubscribe: () => undefined, dead: false };
    link.unsubscribe = replies.subscribe(clientSessionId, (ev) => this.onReplyText(link, ev));
  }

  private onReplyText(link: ReplyLink, ev: ReplyTextEvent): void {
    if (link.dead || this.link !== link) return;
    if (ev.type === "round_end" && ev.toolUse && ev.tools && ev.tools.length > 0 && this.speech?.turnId !== link.turnId) {
      this.deps.send({ type: "activity", turn_id: link.turnId, label: activityLabel(ev.tools) });
    }
    let sentences: string[] = [];
    if (ev.type === "delta") sentences = link.splitter.push(ev.text);
    else if (ev.type === "round_end" && ev.toolUse && (ev.unsaved === true || memoryWriteRound(ev.tools ?? []))) link.splitter.dropRound();
    else if (ev.type === "round_end") sentences = link.splitter.endRound();
    if (ev.type === "done") {
      this.unlink();
      return;
    }
    if (sentences.length === 0) return;
    const job = this.speech?.turnId === link.turnId ? this.speech : this.startJob(link.turnId);
    if (!job) {
      this.unlink();
      return;
    }
    this.enqueue(job, sentences, link.splitter.tail);
  }

  private unlink(): void {
    const link = this.link;
    if (!link) return;
    link.dead = true;
    link.unsubscribe();
    this.link = undefined;
  }

  private speakFinal(turnId: string, text: string): void {
    if (this.awaitsReply === turnId) this.awaitsReply = undefined;
    if (this.link?.turnId === turnId) this.unlink();
    let job: SpeechJob | undefined = this.speech?.turnId === turnId ? this.speech : undefined;
    if (!job) {
      job = this.startJob(turnId);
      if (!job) {
        if (this.endTurnId === turnId) this.endTurnId = undefined;
        return;
      }
    }
    const { unsaid, tail } = notYetSpoken(job.said, text);
    this.enqueue(job, unsaid, tail);
    job.ended = true;
    job.wake?.();
  }

  private startJob(turnId: string): SpeechJob | undefined {
    const taker = this.taker;
    const worker = this.worker;
    if (this.phase !== "active" || !taker || !worker) return undefined;
    if ((this.speech?.exclusive && !this.speech.cancelled) || this.deps.bridge?.questionWaiting?.()) {
      taker.endReply(turnId);
      return undefined;
    }
    if (!taker.beginReply(turnId)) return undefined;
    this.cancelSpeech();
    const job = newJob(turnId);
    this.speech = job;
    background(this.pump(job, taker, worker), "voice");
    return job;
  }

  private enqueue(job: SpeechJob, sentences: string[], tail?: string): void {
    if (job.cancelled || job.ended || sentences.length === 0) return;
    addPieces(job, sentences, tail);
    job.wake?.();
  }

  private async pump(job: SpeechJob, taker: TurnTaker, worker: VoiceWorker): Promise<void> {
    let lang: SpokenLang | undefined;
    let traced: SpokenLang | undefined;
    let ttsFailed = false;
    let tts: string | undefined;
    try {
      for (;;) {
        while (job.queue.length === 0 && !job.ended && !job.cancelled) {
          await new Promise<void>((r) => (job.wake = r));
          job.wake = undefined;
        }
        if (job.cancelled) break;
        const sentence = job.queue.shift();
        if (sentence === undefined) break;
        const first = lang === undefined;
        const clear = first ? taker.whenClearWhoSpeaks() : undefined;
        if (clear) {
          await clear;
          if (job.cancelled) break;
        }
        lang = this.voiceLang(job, sentence, lang);
        if (first) this.deps.send({ type: "speak_started", turn_id: job.turnId, lang });
        this.deps.send({ type: "speak_text", turn_id: job.turnId, text: captionText(sentence) });
        if (!job.turnId.startsWith(BRIDGE_SPEECH_PREFIX)) this.others?.engineSays(job.turnId, sentence);
        const voice = lang;
        const like = voiceOf(voice, this.talk);
        const speaker = speakerFor(voice, this.talk, worker);
        tts = speaker.model;
        job.stream = worker.tts(sentence, voice, (pcm) => {
          if (job.cancelled || this.closed) return;
          if (traced !== voice) {
            traced = voice;
            if (tts) {
              const fallback = this.deps.fallbackFor?.(speaker.lang, tts);
              this.deps.trace?.record({ kind: "spoke", tts, lang: voice, ...(fallback ? { fallback } : {}) });
            }
          }
          sendInFrames(pcm, (bytes) => this.deps.sendAudio(bytes));
          taker.addPlayback(pcm.length);
          this.schedulePlaybackTick();
        }, this.deps.settings().speed, like);
        await job.stream.done;
        job.stream = undefined;
      }
    } catch (err) {
      ttsFailed = true;
      if (!job.cancelled && !this.closed) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[voice] tts failed:", message);
        const what = traced === undefined ? "reply not spoken" : "reply cut short";
        this.deps.trace?.record({ kind: "voice-warning", message: `${what}: speech with ${tts ?? "the voice"} failed (lang ${lang ?? "?"})` });
        this.deps.send({ type: "voice_error", code: "tts_failed", message });
      }
    } finally {
      const cut = job.cancelled;
      const failed = cut || ttsFailed;
      job.cancelled = true;
      const heardAt = failed ? undefined : Math.max(this.now(), taker.playbackEndsAt);
      heard(job, heardAt);
      if (this.speech === job) this.speech = undefined;
      this.silence.talked(taker.playbackEndsAt);
      if (job.langs !== undefined) this.language.replied(job.turnId, job.langs, heardAt);
      if (!this.closed) {
        taker.endReply(job.turnId);
        this.deps.send({ type: "speak_done", turn_id: job.turnId });
        this.schedulePlaybackTick();
        if (this.endTurnId === job.turnId) {
          if (!cut && !this.deps.bridge?.questionWaiting?.()) this.endNow("user_asked");
          else this.endTurnId = undefined;
        }
        if (this.others) background(this.others.learn(), "voice");
      }
    }
  }

  private get talk(): Talk {
    return { tts: this.cfg.tts, added: this.added, recent: this.language.known };
  }

  private voiceLang(job: SpeechJob, sentence: string, previous: SpokenLang | undefined): SpokenLang {
    const fixed = this.replyLang !== "auto" ? this.replyLang : undefined;
    if (job.langFromText !== undefined) return previous ?? identifyLang(job.langFromText, fixed ? [fixed] : [...this.language.known, ...this.added]);
    if (fixed) return fixed;
    const reply = (job.langs ??= this.language.reply(job.turnId, this.added));
    const [user, known] = [reply.lead, [...this.language.known, ...this.added]];
    const lang = (job.tails.has(sentence) ? previous : undefined) ?? (previous ? undefined : openingLang(sentence, [...job.queue, this.link?.turnId === job.turnId ? this.link.splitter.ahead : ""], known)) ?? identifyLang(sentence, [hasLetters(sentence) ? user : previous, user, previous, ...known]);
    reply.add(sentence, lang);
    return lang;
  }

  private cancelSpeech(): void {
    this.played.cut();
    this.language.cut(this.now());
    const job = this.speech;
    if (!job) return;
    if (this.link?.turnId === job.turnId) this.unlink();
    job.cancelled = true;
    job.stream?.cancel();
    job.wake?.();
    this.speech = undefined;
    heard(job, undefined);
  }

  private schedulePlaybackTick(): void {
    this.playback.schedule(this.closed ? undefined : this.taker);
  }

  private onTakerState(s: TakerState): void {
    if (this.phase !== "active") return;
    if (!this.muted) {
      this.sendState(s);
      if (s === "listening" && this.others?.known.state === "ready") this.silence.look();
    }
    this.others?.goOn(s === "listening");
  }

  private sendState(state: VoiceState, detail?: string): void {
    if (this.closed) return;
    this.deps.send(detail === undefined ? { type: "voice_state", state } : { type: "voice_state", state, detail });
  }
}
