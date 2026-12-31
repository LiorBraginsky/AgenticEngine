import type { SpokenLang, VoiceEndReason } from "@agentic/voice-wire";
import type { KnownVoice } from "./known-voice.js";
import type { PhraseVoice } from "./phrase-voice.js";
import type { ShortWordsEvents } from "./short-words.js";
import type { GateTaker } from "./continuation.js";
import type { SpokenTurn } from "./spoken-turn.js";
import type { VoiceWorker } from "./worker-host.js";

export type TakerState = "listening" | "hearing" | "thinking" | "speaking";

export interface TurnTakerEvents extends Partial<ShortWordsEvents> {
  onState(state: TakerState): void;
  onUserTurn(turn: SpokenTurn, voice: PhraseVoice): void;
  onOtherVoice?(turn: SpokenTurn, voice: PhraseVoice): void;
  onSkipped?(turn: SpokenTurn): void;
  onRetract(turnId: string): void;
  onTurnKept?(turnId: string): void;
  onBargeIn(): void;
  onDuck?(on: boolean): void;
  onError(code: string, message: string): void;
  onEnd?(reason: VoiceEndReason): void;
  onTurnError?(code: string, message: string): void;
  onPartial?(text: string, draft: number): void;
}

export type TurnWorker = Pick<VoiceWorker, "vad" | "vadReset" | "turn" | "stt" | "sendsAudioAway"> & Partial<Pick<VoiceWorker, "voices">>;

export interface Turns extends GateTaker {
  readonly state: TakerState;
  readonly playbackEndsAt: number;
  feed(pcm: Int16Array): void;
  reset(): void;
  dispose(): void;
  openTurn(id: string, startedAt?: number, current?: boolean): void;
  beginReply(turnId: string): boolean;
  endReply(turnId: string): void;
  addPlayback(samples: number): number;
  stopPlayback(): void;
  whenClearWhoSpeaks(): Promise<void> | undefined;
  takeAside(turnId: string): boolean;
  openAside(turnId: string, aheadOf?: number): boolean;
  skip(turn: SpokenTurn): void;
  whoSpeaks(): { startedAt: number; voice: PhraseVoice } | undefined;
  settled(): Promise<void>;
  vadSettled(): Promise<void>;
}

export interface TurnTakerOptions {
  worker: TurnWorker;
  events: TurnTakerEvents;
  now?: () => number;
  bargeIn?: boolean;
  newId?: () => string;
  prior?: () => string;
  offered?: () => readonly SpokenLang[];
  langOf?: (text: string) => SpokenLang;
  interim?: boolean;
  known?: Pick<KnownVoice, "state" | "whose">;
}
