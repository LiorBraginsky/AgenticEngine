/** What a turn trace records (apps/daemon/src/turn-trace.ts writes it): types only. */
export type TraceEntry =
  /** A spoken turn was transcribed. */
  | { kind: "heard"; stt: string; lang: string }
  /**
   * The brain (or Claude Code) answered a turn. `model` is null for the offline test agent.
   * `calls`: model calls the brain loop made for this turn (each tool round is one); absent
   * when the agent does not count. Not in it: calls outside the turn (memory, ritual prep, a
   * Claude Code report's summary). Every call of every role has its own `[model-cost]` line.
   */
  | { kind: "answered"; agent: string; model: string | null; ok: boolean; ms: number; calls?: number; error?: string }
  /** A spoken turn went to Claude Code (its answer is spoken by Claude Code's own channel). */
  | { kind: "routed"; to: "claude-code" }
  /** A reply was spoken. `fallback` names the voice that stood in for `tts` (it failed to load). */
  | { kind: "spoke"; tts: string; lang: string; fallback?: string }
  /** The voice worker reported a problem (e.g. a voice failed to load). */
  | { kind: "voice-warning"; message: string };

/** What a part that reports turns needs (tests pass a list). */
export interface TraceSink {
  record(e: TraceEntry): void;
}

export type TimedEntry = TraceEntry & { at: string };
