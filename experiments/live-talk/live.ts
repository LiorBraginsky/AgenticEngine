import type { SpeechFault } from "../../apps/daemon/domains/models/index.js";

export type { SpeechFault };

export interface LiveGuarantees {
  unasked: "never" | "after-turn" | "any-time";
  words: "exact" | "read" | "retold";
  tie: "id" | "order" | "none";
  endMark: boolean;
  reportsWords: boolean;
  userStart: "event" | "words";
  wordsDuringSpeech: boolean;
  turnEnd: "event" | "words";
  hears: "recogniser" | "model";
  cancel: "by-ref" | "current" | "none";
}

export interface LiveLimits {
  maxOpenMs: number;
  quietCloseMs: number;
  leadHoldMs: number;
  ownWaitMs: number;
  noSoundMs: number;
  phraseQuietMs: number;
  seedTurns: number;
  openUsdPerMin: number | null;
  usdPerSay: number;
  listed: readonly string[];
}

export interface LiveSay {
  text: string;
  lang: string;
}

export interface LiveSeed {
  from: "user" | "engine";
  text: string;
}

export type LiveEvent =
  | { kind: "user-start"; phrase?: string }
  | { kind: "user-end"; phrase?: string }
  | { kind: "user-words"; text: string; how: "so-far" | "more"; final: boolean; phrase?: string }
  | { kind: "wants-answer" }
  | { kind: "sound"; ref: string; tag?: string; pcm: Int16Array }
  | { kind: "words"; ref: string; tag?: string; text: string }
  | { kind: "done"; ref: string; tag?: string; ok: boolean }
  | { kind: "meter"; usd: number | null }
  | { kind: "closed"; why: SpeechFault | "expired" };

export interface OpenLive {
  mic(pcm: Int16Array): void;
  say(tag: string, what: LiveSay): void;
  cancel(ref?: string): void;
  forget(): void;
  hints(langs: readonly string[]): void;
  close(): void;
  readonly maxOpenMs?: number;
}

export type LocalSocket = WebSocket;

export interface LiveCall {
  connect(url: string, headers: Record<string, string>): LocalSocket;
  key: string;
  base?: string;
}

export interface LiveOpening {
  model: string;
  voice: string;
  langs: readonly string[];
  seed: readonly LiveSeed[];
}

export interface LiveAdapter {
  guarantees: LiveGuarantees;
  limits: LiveLimits;
  model: string;
  open(opts: LiveOpening, call: LiveCall, on: (ev: LiveEvent) => void): Promise<OpenLive>;
}

export type SayClass = "plain" | "exact" | "binding";
export type WordCheck = "whole" | "prefix" | "after" | "refuse";
export type GateLevel = "bound" | "ordered" | "window";
export type Dropped = "unasked" | "untied" | "outside" | "differs" | "too-long" | "late";
export type SaidHow = "as-written" | "differently" | "unchecked" | "not-said";

export const SOUND_RATE = 24_000;
export const msOf = (pcm: Int16Array): number => (pcm.length / SOUND_RATE) * 1000;

export interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

export const wallClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, Math.max(0, ms));
    return () => clearTimeout(timer);
  },
};
