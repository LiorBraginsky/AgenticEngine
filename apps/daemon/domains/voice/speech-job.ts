import type { TtsStream } from "./worker-host.js";

export interface SpeechJob {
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
}

export function heard(job: SpeechJob, at: number | undefined): void {
  const fn = job.onHeard;
  job.onHeard = undefined;
  fn?.(at);
}
