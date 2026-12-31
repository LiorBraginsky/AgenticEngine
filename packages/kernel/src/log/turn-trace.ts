import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { TimedEntry, TraceEntry, TraceSink } from "./trace-types.js";
import { redact } from "./redact.js";

export type { TimedEntry, TraceEntry } from "./trace-types.js";

const RING = 30;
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
    if (entry.kind !== "played" && entry.kind !== "unheard") this.ring.push(entry);
    if (this.ring.length > RING) this.ring.shift();
    this.log(`[turn] ${describe(entry)}`);
    this.append(entry);
  }

  recent(n = 12): TimedEntry[] {
    return this.ring.slice(-n).reverse();
  }

  private rotateIfLarge(): void {
    if (!this.file) return;
    try {
      if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) > this.maxBytes) renameSync(this.file, `${this.file}.1`);
    } catch {
    }
  }

  private append(entry: TimedEntry): void {
    if (!this.file || this.fileFailed) return;
    if (++this.appended % 100 === 0) this.rotateIfLarge();
    try {
      mkdirSync(join(this.file, ".."), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (err) {
      this.fileFailed = true;
      console.error("[turn] cannot write turns.log:", err instanceof Error ? err.message : String(err));
    }
  }
}

function scrub(e: TraceEntry): TraceEntry {
  if (e.kind === "answered" && e.error !== undefined) return { ...e, error: redact(e.error) };
  if (e.kind === "voice-warning") return { ...e, message: redact(e.message) };
  return e;
}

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
    case "played":
      return `played ${e.ms} ms: ${e.gaps} gaps (${e.gapMs} ms), ${e.stalls} stalls (${e.stallMs} ms), page late ${e.pageLateMs} ms, ${e.sampleRate} Hz, mic ${e.mic ? "on" : "off"}`;
    case "unheard":
      return `${e.ms} ms of sound left out (${e.why})`;
    case "voice-warning":
      return `voice warning: ${e.message}`;
  }
}
