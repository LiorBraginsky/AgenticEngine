export type TraceEntry =
  | { kind: "heard"; stt: string; lang: string }
  | { kind: "answered"; agent: string; model: string | null; ok: boolean; ms: number; calls?: number; error?: string }
  | { kind: "routed"; to: "claude-code" }
  | { kind: "spoke"; tts: string; lang: string; fallback?: string }
  | { kind: "played"; ms: number; gaps: number; gapMs: number; stalls: number; stallMs: number; pageLateMs: number; sampleRate: number; mic: boolean }
  | { kind: "unheard"; why: "short" | "engine-busy" | "faint" | "not-an-answer" | "no-words"; ms: number }
  | { kind: "voice-warning"; message: string };

export interface TraceSink {
  record(e: TraceEntry): void;
}

export type TimedEntry = TraceEntry & { at: string };
