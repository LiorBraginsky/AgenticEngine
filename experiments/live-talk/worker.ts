import type { SpokenLang } from "../../packages/voice-wire/src/index.js";
import type { Turns, TurnTakerOptions } from "../../apps/daemon/domains/voice/taker-options.js";
import { VoiceWorkerError, type TtsStream, type VoiceWorker, type WorkerEvent } from "../../apps/daemon/domains/voice/worker-host.js";
import { wordCheck } from "./gate.js";
import type { SaidHow, SayClass } from "./live.js";
import { POINTER, sayClass } from "./say-class.js";
import type { LiveTalk } from "./talk.js";
import { LiveTurns, type LiveTurnsDeps } from "./turns.js";

export interface LiveWorkerDeps extends LiveTurnsDeps {
  waiting(): boolean;
  onSaid?(text: string, must: SayClass, how: SaidHow): void;
}

const notLive = (): Promise<never> => Promise.reject(new VoiceWorkerError("worker_error", "Live has no local hearing"));

export class LiveVoiceWorker implements VoiceWorker {
  readonly exited = false;
  readonly pid = undefined;
  readonly sendsAudioAway = true;
  talk: LiveTalk | undefined;
  private changed = false;
  private pointed = false;
  private readonly listeners = new Set<(ev: WorkerEvent) => void>();

  constructor(
    private readonly newTalk: () => LiveTalk,
    private readonly deps: LiveWorkerDeps,
  ) {}

  turns(opts: TurnTakerOptions): Turns {
    this.talk = this.newTalk();
    return new LiveTurns(this.talk, opts, {
      ...this.deps,
      onTurn: () => {
        this.changed = false;
        this.pointed = false;
        this.deps.onTurn?.();
      },
    });
  }

  acted(): void {
    this.changed = true;
  }

  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void): TtsStream {
    const cancelled = new AbortController();
    return { done: this.speak(text, lang, onChunk, cancelled.signal), cancel: () => cancelled.abort() };
  }

  private async speak(text: string, lang: string, onChunk: (pcm: Int16Array) => void, signal: AbortSignal): Promise<void> {
    const talk = this.talk;
    if (!talk || talk.ended) throw new VoiceWorkerError("worker_error", "the Live talk is over");
    const must = sayClass(text, { waiting: this.deps.waiting(), acted: this.changed });
    if (wordCheck(talk.guarantees, must) === "refuse") {
      this.deps.onSaid?.(text, must, "not-said");
      if (this.pointed) return;
      this.pointed = true;
      await talk.say({ text: POINTER[lang] ?? POINTER["en"]!, lang }, "plain", onChunk, signal);
      return;
    }
    this.deps.onSaid?.(text, must, await talk.say({ text, lang }, must, onChunk, signal));
  }

  ensureLoaded(): Promise<void> {
    return Promise.resolve();
  }
  vadReset(): Promise<void> {
    return Promise.resolve();
  }
  vad = notLive;
  turn = notLive;
  stt = notLive;
  voices(): Promise<Float32Array[]> {
    return Promise.resolve([]);
  }
  hearsWith(): string | undefined {
    return this.talk?.label;
  }
  onEvent(listener: (ev: WorkerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  dispose(): Promise<void> {
    this.talk?.close();
    return Promise.resolve();
  }
}
