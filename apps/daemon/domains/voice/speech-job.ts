import type { TtsStream } from "./worker-host.js";

export type SpeechJob = {
  turnId: string;
  cancelled: boolean;
  stream: TtsStream | undefined;
  queue: string[];
  said: string[];
  ended: boolean;
  wake: (() => void) | undefined;
  onHeard?: ((heardAt: number | undefined) => void) | undefined;
  exclusive?: boolean;
  langFromText?: string;
  cues?: Map<number, () => void>;
  before?: SpeechJob | undefined;
  over?: Promise<void>;
};

export type AnnounceResult = { spoken: true } | { spoken: false; reason: string };
export interface AnnounceOptions {
  exclusive?: boolean;
  onHeard?: (heardAt: number | undefined) => void;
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
