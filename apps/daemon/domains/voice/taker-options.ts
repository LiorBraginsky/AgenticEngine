import type { SpokenLang } from "@agentic/voice-wire";
import type { KnownVoice } from "./known-voice.js";
import type { PhraseVoice } from "./phrase-voice.js";
import type { ShortWordsEvents } from "./short-words.js";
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
  onTurnError?(code: string, message: string): void;
  onPartial?(text: string, draft: number): void;
}

export type TurnWorker = Pick<VoiceWorker, "vad" | "vadReset" | "turn" | "stt" | "sendsAudioAway"> & Partial<Pick<VoiceWorker, "voices">>;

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
