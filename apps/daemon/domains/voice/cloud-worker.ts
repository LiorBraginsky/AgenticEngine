import { faultOf, type CloudHearing, type CloudSpeaking, type SpeechFault } from "../models/index.js";
import type { SpeechSpeed } from "@agentic/contracts";
import type { SpokenLang } from "@agentic/voice-wire";
import type { Heard } from "./listening.js";
import { VoiceWorkerError, type LoadConfig, type TtsStream, type VoiceWorker, type WorkerEvent } from "./worker-host.js";

export interface CloudVoice {
  hearing(): CloudHearing | undefined;
  speaking(): CloudSpeaking | undefined;
}

export const CLOUD_RETRY_MS = 30_000;

const FACTOR: Readonly<Record<SpeechSpeed, number>> = { slow: 0.85, normal: 1, fast: 1.2 };

const WHY: Readonly<Record<SpeechFault, string>> = {
  no_key: "it has no key",
  refused: "it did not accept the key",
  offline: "it could not be reached",
  limit: "its limit or credit is used up",
  not_downloaded: "not downloaded",
  unavailable: "not set up",
  failed: "it answered with an error",
};

export class CloudVoiceWorker implements VoiceWorker {
  private readonly stop = new AbortController();
  private readonly listeners = new Set<(ev: WorkerEvent) => void>();
  private failure: { id: string; at: number; why: SpeechFault; told: Set<string> } | undefined;
  private loadedWithoutEars = false;
  private loads = 0;

  constructor(
    private readonly local: VoiceWorker,
    private readonly cloud: CloudVoice,
    private readonly config: () => LoadConfig,
    private readonly now: () => number = Date.now,
  ) {}

  get exited(): boolean {
    return this.local.exited;
  }

  get pid(): number | undefined {
    return this.local.pid;
  }

  get sendsAudioAway(): boolean {
    return this.cloud.hearing() !== undefined;
  }

  hearsWith(): string | undefined {
    return this.cloud.hearing()?.id;
  }

  speaksWith(lang?: SpokenLang): string | undefined {
    const speaking = this.cloud.speaking();
    return lang === undefined || speaking?.speaks(lang) ? speaking?.id : undefined;
  }

  retryCloud(): void {
    this.failure = undefined;
  }

  async ensureLoaded(cfg: LoadConfig, opts?: { again?: () => LoadConfig }): Promise<void> {
    const load = ++this.loads;
    if (cfg.cloudHears) this.loadedWithoutEars = true;
    const again = opts?.again;
    await this.local.ensureLoaded(this.spokenHere(cfg), again && { again: () => this.spokenHere(again()) });
    if (load === this.loads) this.loadedWithoutEars = cfg.cloudHears === true;
  }

  private spokenHere(cfg: LoadConfig): LoadConfig {
    return cfg.speakFirst ? { ...cfg, speakFirst: cfg.speakFirst.filter((lang) => this.speaksWith(lang) === undefined) } : cfg;
  }

  warm(lang: SpokenLang): void {
    if (this.speaksWith(lang) === undefined) this.local.warm?.(lang);
  }

  vad(pcm: Int16Array): Promise<number[]> {
    return this.local.vad(pcm);
  }

  vadReset(): Promise<void> {
    return this.local.vadReset();
  }

  turn(pcm: Int16Array): Promise<number> {
    return this.local.turn(pcm);
  }

  async stt(pcm: Int16Array, prior: string, opts?: { caption?: boolean; lang?: SpokenLang }): Promise<Heard> {
    const hearing = this.cloud.hearing();
    if (!hearing) {
      if (this.loadedWithoutEars) await this.ensureLoaded(this.config());
      return this.local.stt(pcm, prior, opts);
    }
    if (opts?.caption) return { text: "", lang: "" };
    try {
      return await hearing.hear(pcm, this.stop.signal);
    } catch (err) {
      const why = faultOf(err);
      console.error(`[voice] ${hearing.id} could not listen (${why})`);
      throw new VoiceWorkerError("worker_error", `${hearing.label} did not hear you: ${WHY[why]}.`);
    }
  }

  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void, speed?: SpeechSpeed, voiceOf?: SpokenLang): TtsStream {
    const speaking = this.cloud.speaking();
    if (!speaking?.speaks(lang)) return this.local.tts(text, lang, onChunk, speed, voiceOf);
    if (this.failure?.id === speaking.id && this.now() - this.failure.at < CLOUD_RETRY_MS) {
      this.tell(speaking, this.failure, lang, voiceOf);
      return this.local.tts(text, lang, onChunk, speed, voiceOf);
    }
    const cancelled = new AbortController();
    let standIn: TtsStream | undefined;
    const done = this.speak(speaking, text, lang, FACTOR[speed ?? "normal"], onChunk, cancelled.signal, voiceOf, () => (standIn = this.local.tts(text, lang, onChunk, speed, voiceOf)));
    return {
      done,
      cancel: () => {
        cancelled.abort();
        standIn?.cancel();
      },
    };
  }

  private async speak(speaking: CloudSpeaking, text: string, lang: SpokenLang, factor: number, onChunk: (pcm: Int16Array) => void, cancelled: AbortSignal, voiceOf: SpokenLang | undefined, local: () => TtsStream): Promise<void> {
    let sounded = false;
    let why: SpeechFault = "failed";
    try {
      await speaking.speak(text, lang, (pcm) => {
        if (cancelled.aborted) return;
        if (!sounded) {
          this.failure = undefined;
          this.emit({ ev: "loaded", model: speaking.id });
        }
        sounded = true;
        onChunk(pcm);
      }, AbortSignal.any([cancelled, this.stop.signal]), factor);
      if (sounded || cancelled.aborted) return;
    } catch (err) {
      if (cancelled.aborted) return;
      why = faultOf(err);
    }
    if (this.stop.signal.aborted) throw new VoiceWorkerError("worker_stopped", "voice worker stopped");
    this.failure = { id: speaking.id, at: this.now(), why, told: new Set() };
    this.tell(speaking, this.failure, lang, voiceOf);
    if (sounded) throw new VoiceWorkerError("worker_error", `${speaking.label} stopped in the middle: ${WHY[why]}.`);
    await local().done;
  }

  private tell(speaking: CloudSpeaking, { why, told }: { why: SpeechFault; told: Set<string> }, lang: SpokenLang, voiceOf: SpokenLang = lang): void {
    if (told.has(lang)) return;
    told.add(lang);
    this.emit({ ev: "warning", message: `${speaking.id} could not speak (${why})`, model: speaking.id, label: speaking.label, lang, fallback: this.config().tts[voiceOf], why: WHY[why], during: "speaking" });
  }

  onEvent(listener: (ev: WorkerEvent) => void): () => void {
    const off = this.local.onEvent(listener);
    this.listeners.add(listener);
    return () => {
      off();
      this.listeners.delete(listener);
    };
  }

  async dispose(reason?: string): Promise<void> {
    this.stop.abort();
    await this.local.dispose(reason);
  }

  private emit(ev: WorkerEvent): void {
    for (const l of [...this.listeners]) l(ev);
  }
}
