/**
 * The voice chain as the wire saw it: every frame the overlay and the daemon exchanged on the main
 * socket ("/") and the voice socket ("/voice"), in order, decoded into small events. Both the L1
 * voice test (fake worker, mock brain) and the live suite (real models, real brain) assert on it,
 * so a passing run says what really happened, in what order, and how long each step took.
 *
 * Kept in memory only: transcripts and replies are never written to the repo or to logs here.
 */
import type { FrameTap } from "./harness.js";

export type ChainEvent =
  | { at: number; kind: "voice_state"; state: string; detail?: string }
  | { at: number; kind: "user_partial"; text: string }
  | { at: number; kind: "user_turn"; turnId: string; text: string; lang: string }
  | { at: number; kind: "turn_retracted"; turnId: string }
  | { at: number; kind: "session_start"; text: string; clientSessionId?: string }
  | { at: number; kind: "session_ack"; sessionId: string; clientSessionId?: string }
  | { at: number; kind: "reply_text"; sessionId: string; text: string }
  | { at: number; kind: "tool_call"; sessionId: string; primitive: string }
  | { at: number; kind: "session_end"; sessionId: string; reason: string }
  | { at: number; kind: "turn_link"; turnId: string; clientSessionId: string }
  | { at: number; kind: "speak"; turnId: string; text: string }
  | { at: number; kind: "speak_started"; turnId: string; lang: string }
  | { at: number; kind: "speak_text"; turnId: string; text: string }
  | { at: number; kind: "speech_audio"; samples: number }
  | { at: number; kind: "speak_done"; turnId: string }
  | { at: number; kind: "voice_error"; code: string; message: string }
  | { at: number; kind: "voice_end"; reason: string }
  | { at: number; kind: "other"; dir: "up" | "down"; path: string; type: string };

export class ChainRecorder {
  readonly events: ChainEvent[] = [];
  /** Speech the daemon sent (PCM16 mono, 24 kHz), all of it, in order. */
  private readonly speech: Int16Array[] = [];
  private speechSamples = 0;

  /** Pass as EngineOptions.onFrame. */
  readonly tap: FrameTap = ({ dir, path, data, at }) => {
    if (typeof data !== "string") {
      if (path === "/voice" && dir === "down") {
        const copy = new Int16Array(data.byteLength >> 1);
        Buffer.from(copy.buffer).set(data.subarray(0, copy.byteLength));
        this.speech.push(copy);
        this.speechSamples += copy.length;
        // One event per burst, not per 20 ms frame.
        const last = this.events[this.events.length - 1];
        if (last?.kind === "speech_audio") last.samples += copy.length;
        else this.events.push({ at, kind: "speech_audio", samples: copy.length });
      }
      return; // mic audio up: not recorded
    }
    let m: Record<string, unknown>;
    try { m = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    const type = typeof m.type === "string" ? m.type : "?";
    const s = (k: string): string => (typeof m[k] === "string" ? (m[k] as string) : "");
    const e = decode(type, m, s, at);
    this.events.push(e ?? { at, kind: "other", dir, path, type });
  };

  /** Speech samples received so far (use as a mark before a turn). */
  get speechMark(): number { return this.speechSamples; }

  /** The speech received after `mark`, as one PCM16 24 kHz buffer. */
  speechSince(mark: number): Int16Array {
    const out = new Int16Array(this.speechSamples - mark);
    let pos = 0;
    let skip = mark;
    for (const c of this.speech) {
      if (skip >= c.length) { skip -= c.length; continue; }
      const part = c.subarray(skip);
      out.set(part, pos);
      pos += part.length;
      skip = 0;
    }
    return out;
  }

  since(i: number): ChainEvent[] { return this.events.slice(i); }

  first<K extends ChainEvent["kind"]>(kind: K, from = 0, pred?: (e: Extract<ChainEvent, { kind: K }>) => boolean): Extract<ChainEvent, { kind: K }> | undefined {
    for (const e of this.events.slice(from)) {
      if (e.kind === kind && (!pred || pred(e as Extract<ChainEvent, { kind: K }>))) return e as Extract<ChainEvent, { kind: K }>;
    }
    return undefined;
  }

  /** States the voice socket reported from index `from` on, with repeats collapsed. */
  states(from = 0): string[] {
    const out: string[] = [];
    for (const e of this.events.slice(from)) {
      if (e.kind === "voice_state" && out[out.length - 1] !== e.state) out.push(e.state);
    }
    return out;
  }

  /** A short, content-free timeline for a report: kinds and times only. */
  timeline(from = 0): string {
    const evs = this.events.slice(from);
    const t0 = evs[0]?.at ?? 0;
    return evs
      .map((e) => `+${String(e.at - t0).padStart(6)} ms  ${e.kind}${e.kind === "voice_state" ? ` ${e.state}${e.detail ? ` (${e.detail})` : ""}` : ""}${e.kind === "other" ? ` ${e.dir} ${e.path} ${e.type}` : ""}`)
      .join("\n");
  }
}

function decode(type: string, m: Record<string, unknown>, s: (k: string) => string, at: number): ChainEvent | undefined {
  switch (type) {
    case "voice_state": return { at, kind: "voice_state", state: s("state"), ...(s("detail") ? { detail: s("detail") } : {}) };
    case "user_partial": return { at, kind: "user_partial", text: s("text") };
    case "user_turn": return { at, kind: "user_turn", turnId: s("turn_id"), text: s("text"), lang: s("lang") };
    case "turn_retracted": return { at, kind: "turn_retracted", turnId: s("turn_id") };
    case "session_start": return { at, kind: "session_start", text: s("text"), ...(s("client_session_id") ? { clientSessionId: s("client_session_id") } : {}) };
    case "session_ack": return { at, kind: "session_ack", sessionId: s("session_id"), ...(s("client_session_id") ? { clientSessionId: s("client_session_id") } : {}) };
    case "session_end": return { at, kind: "session_end", sessionId: s("session_id"), reason: s("reason") };
    case "turn_link": return { at, kind: "turn_link", turnId: s("turn_id"), clientSessionId: s("client_session_id") };
    case "speak": return { at, kind: "speak", turnId: s("turn_id"), text: s("text") };
    case "speak_started": return { at, kind: "speak_started", turnId: s("turn_id"), lang: s("lang") };
    case "speak_text": return { at, kind: "speak_text", turnId: s("turn_id"), text: s("text") };
    case "speak_done": return { at, kind: "speak_done", turnId: s("turn_id") };
    case "voice_error": return { at, kind: "voice_error", code: s("code"), message: s("message") };
    case "voice_end": return { at, kind: "voice_end", reason: s("reason") };
    case "tool_call": {
      // payload = { tool, args } (@agentic/protocol ToolCallPayload); show_text args.text.content.
      const payload = (m.payload ?? {}) as { tool?: unknown; args?: { text?: { content?: unknown } } };
      const tool = typeof payload.tool === "string" ? payload.tool : "?";
      const sessionId = s("session_id");
      const content = payload.args?.text?.content;
      if (tool === "show_text" && typeof content === "string") return { at, kind: "reply_text", sessionId, text: content };
      return { at, kind: "tool_call", sessionId, primitive: tool };
    }
    default: return undefined;
  }
}

/**
 * Checks that `kinds` occur in this order within `events` (other events may sit between them).
 * Returns the first missing step, or undefined when the whole sequence is there.
 */
export function missingStep(events: readonly ChainEvent[], kinds: readonly ChainEvent["kind"][]): string | undefined {
  let i = 0;
  for (const k of kinds) {
    while (i < events.length && events[i]!.kind !== k) i++;
    if (i === events.length) return k;
    i++;
  }
  return undefined;
}
