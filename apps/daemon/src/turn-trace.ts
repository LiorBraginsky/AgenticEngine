/**
 * Who handled each turn: which model heard it (STT), which agent and model answered it, which
 * voice spoke it. Added after the 2026-12-10 live test, where nothing in the logs could tell
 * whether Claude or the offline test agent had answered, or which voice was speaking.
 *
 * Content-free by design: model ids, languages, timings and error codes only, never what was
 * said or answered. The two free-text fields (an error, a voice warning) are redacted (log-guard.ts). Each entry goes to three places:
 *   - one `[turn] …` line on stdout (the app writes it to <dataDir>/logs/daemon.log),
 *   - <dataDir>/logs/turns.log, one JSON object per line (owner-only), so
 *     `tail -f ~/.agentic-engine/logs/turns.log` shows only this,
 *   - a ring of the last entries that GET /settings returns (Settings → Model shows them).
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./log-guard.js";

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

const RING = 30;
/** turns.log is rotated (at start and every 100 entries) once past this (the previous one kept as turns.log.1). */
const MAX_LOG_BYTES = 2 * 1024 * 1024;

export class TurnTrace implements TraceSink {
  private readonly ring: TimedEntry[] = [];
  private readonly file: string | undefined;
  private fileFailed = false;

  private readonly maxBytes: number;
  private appended = 0;

  constructor(opts: { dataDir?: string; now?: () => Date; log?: (line: string) => void; maxLogBytes?: number } = {}) {
    this.file = opts.dataDir ? join(opts.dataDir, "logs", "turns.log") : undefined;
    this.maxBytes = opts.maxLogBytes ?? MAX_LOG_BYTES;
    this.rotateIfLarge();
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? ((l) => console.log(l));
  }

  private readonly now: () => Date;
  private readonly log: (line: string) => void;

  record(e: TraceEntry): void {
    const entry: TimedEntry = { at: this.now().toISOString(), ...scrub(e) };
    this.ring.push(entry);
    if (this.ring.length > RING) this.ring.shift();
    this.log(`[turn] ${describe(entry)}`);
    this.append(entry);
  }

  /** The newest entries, newest first. */
  recent(n = 12): TimedEntry[] {
    return this.ring.slice(-n).reverse();
  }

  /** Past the cap, turns.log becomes turns.log.1 (replacing an older one). */
  private rotateIfLarge(): void {
    if (!this.file) return;
    try {
      if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) > this.maxBytes) renameSync(this.file, `${this.file}.1`);
    } catch {
      // append() reports a file problem once
    }
  }

  private append(entry: TimedEntry): void {
    if (!this.file || this.fileFailed) return;
    // Size check at start and every 100 entries: a daemon up for weeks still rotates.
    if (++this.appended % 100 === 0) this.rotateIfLarge();
    try {
      mkdirSync(join(this.file, ".."), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (err) {
      // The trace must never break a turn: report once and keep the stdout line.
      this.fileFailed = true;
      console.error("[turn] cannot write turns.log:", err instanceof Error ? err.message : String(err));
    }
  }
}

/**
 * The two free-text fields come from outside (a model vendor's error, the voice worker's
 * warning) and can quote a key or a token: redacted before the ring, the log line and the file.
 */
function scrub(e: TraceEntry): TraceEntry {
  if (e.kind === "answered" && e.error !== undefined) return { ...e, error: redact(e.error) };
  if (e.kind === "voice-warning") return { ...e, message: redact(e.message) };
  return e;
}

/** One human line per entry (also used by tests). */
export function describe(e: TraceEntry): string {
  switch (e.kind) {
    case "heard":
      return `heard by ${e.stt} (lang ${e.lang})`;
    case "answered": {
      const who = e.agent === "mock" ? "OFFLINE TEST AGENT (mock, no model call)" : `${e.agent} ${e.model ?? "?"}`;
      const calls = e.calls !== undefined && e.calls !== 1 ? ` (${e.calls} model calls)` : "";
      return `answered by ${who} in ${e.ms} ms${calls}${e.ok ? "" : ` FAILED ${e.error ?? ""}`.trimEnd()}`;
    }
    case "routed":
      return "sent to Claude Code (not Engine's brain)";
    case "spoke":
      return e.fallback ? `spoken by ${e.fallback} INSTEAD OF ${e.tts} (lang ${e.lang})` : `spoken by ${e.tts} (lang ${e.lang})`;
    case "voice-warning":
      return `voice warning: ${e.message}`;
  }
}
