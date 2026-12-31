import type { SpeechCues } from "./speech-cues.js";
import type { SilenceMinutes, SpeechSpeed } from "@agentic/contracts";
import type { TraceSink } from "@agentic/kernel";
import type { ModelClient } from "../models/index.js";
import type { ReplyLang, ServerMessage, SpokenLang } from "@agentic/voice-wire";
import type { LanguageWindow } from "./add-language.js";
import type { ReplyTap } from "./reply-tap.js";
import type { CardWords } from "./short-words.js";
import type { LoadConfig, VoiceWorker } from "./worker-host.js";

export interface VoiceSettings extends LoadConfig {
  replyLang: ReplyLang;
  speed?: SpeechSpeed;
  silenceMinutes?: SilenceMinutes | undefined;
}

export const loadConfigOf = ({ stt, tts, added, listen, cloudHears, speakers }: VoiceSettings): LoadConfig => ({
  stt,
  tts,
  ...(added ? { added } : {}),
  ...(listen ? { listen } : {}),
  ...(cloudHears ? { cloudHears } : {}),
  ...(speakers ? { speakers } : {}),
});

export const withSpeakersOf = (talk: LoadConfig, next: LoadConfig): LoadConfig =>
  next.speakers ? { ...next, speakers: Object.fromEntries(Object.entries(next.speakers).map(([model, speaker]) => [model, talk.speakers?.[model] ?? speaker])) } : next;

export interface VoiceSessionDeps {
  send(msg: ServerMessage): void;
  sendAudio(pcm: Uint8Array): void;
  acquireWorker(): VoiceWorker;
  settings(): VoiceSettings;
  now?: () => number;
  bargeIn?: boolean;
  newId?: () => string;
  replies?: ReplyTap;
  interim?: boolean;
  bridge?: BridgeLink;
  card?: CardWords;
  trace?: TraceSink;
  brain?: () => ModelClient | undefined;
  fallbackFor?: (lang: string, model: string) => string | undefined;
  onLinked?: (clientSessionId: string, turnId: string) => void;
  onLeft?: (startedAt: number) => void;
  cues?: SpeechCues;
  lastReplies?: () => readonly string[];
  expectedLang?: () => SpokenLang;
  onHeardLang?: (lang: SpokenLang) => void;
  languageWindow?: LanguageWindow;
}

export interface BridgeLink {
  readonly connected: boolean;
  readonly unavailableReason?: string | undefined;
  consumeAnswer?(text: string, startedAt: number): boolean;
  questionWaiting?(): boolean;
  working?(): boolean;
  forward(text: string): boolean;
}
