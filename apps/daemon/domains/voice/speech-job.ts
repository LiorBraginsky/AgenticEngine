import type { ReplyLanguages } from "./conversation-language.js";
import { SPEECH_SAMPLE_RATE } from "@agentic/voice-wire";
import type { TtsStream } from "./worker-host.js";

const SPEECH_FRAME_SAMPLES = SPEECH_SAMPLE_RATE / 2;

export type SpeechJob = {
  turnId: string;
  cancelled: boolean;
  stream: TtsStream | undefined;
  queue: string[];
  said: string[];
  tails: Set<string>;
  ended: boolean;
  wake: (() => void) | undefined;
  onHeard?: ((heardAt: number | undefined) => void) | undefined;
  exclusive?: boolean;
  langFromText?: string;
  cues?: Map<number, () => void>;
  before?: SpeechJob | undefined;
  over?: Promise<void>;
  langs?: ReplyLanguages;
};

export function newJob(turnId: string, more: Partial<SpeechJob> = {}): SpeechJob {
  return { turnId, cancelled: false, stream: undefined, queue: [], said: [], tails: new Set(), ended: false, wake: undefined, ...more };
}

export function addPieces(job: SpeechJob, pieces: readonly string[], tail?: string): void {
  if (tail !== undefined) job.tails.add(tail);
  job.queue.push(...pieces);
  job.said.push(...pieces);
}

export function sendInFrames(pcm: Int16Array, send: (bytes: Uint8Array) => void): void {
  for (let i = 0; i < pcm.length; i += SPEECH_FRAME_SAMPLES) {
    const part = pcm.subarray(i, i + SPEECH_FRAME_SAMPLES);
    send(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  }
}

export type AnnounceResult = { spoken: true } | { spoken: false; reason: string };
export interface AnnounceOptions {
  exclusive?: boolean;
  onHeard?: (heardAt: number | undefined) => void;
  onCut?: () => void;
  polite?: boolean;
  requireUnmuted?: boolean;
  langFromText?: boolean;
}

export const ANNOUNCE_BUSY = "busy";

export function silence(job: SpeechJob): void {
  job.cancelled = true;
  job.stream?.cancel();
  job.wake?.();
  heard(job, undefined);
}

export function heard(job: SpeechJob, at: number | undefined): void {
  const fn = job.onHeard;
  job.onHeard = undefined;
  fn?.(at);
}
