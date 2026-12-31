import type { LiveAdapter, LiveSeed } from "../live.js";
import { geminiLive } from "../vendors/gemini-live.js";
import { gptLive } from "../vendors/gpt-live.js";
import { grokVoice } from "../vendors/grok-voice.js";
import { openaiRealtime } from "../vendors/openai-realtime.js";
import { b64 } from "../vendors/wire.js";

export type Row = "BOUND-READ" | "ORDER-EXACT" | "WINDOW-END" | "WINDOW-NOEND";

export type Received = { kind: "setup"; seed: LiveSeed[] } | { kind: "mic"; samples: number } | { kind: "say"; text: string; tag?: string; answersCall?: boolean } | { kind: "cancel"; ref?: string } | { kind: "forget" } | { kind: "other"; type: string };

type Json = Record<string, unknown>;

export interface Dialect {
  row: Row;
  vendor: string;
  adapter: LiveAdapter;
  parallel: boolean;
  read(frame: Json): Received;
  hello(expiresAt: number): Json[];
  userStart(item: string): Json[];
  userWords(item: string, soFar: string, piece: string): Json[];
  userEnd(item: string): Json[];
  userFinal(item: string, text: string): Json[];
  wantsAnswer(smuggled?: string): Json[];
  accepted(): Json[];
  replyStart(ref: string, tag: string | undefined): Json[];
  sound(ref: string, pcm: Int16Array): Json[];
  told(ref: string, piece: string): Json[];
  replyEnd(ref: string, status: "completed" | "cancelled"): Json[];
  usage(usd: number): Json[];
  expired(): Json[];
}

const at = (v: unknown, ...path: (string | number)[]): unknown => path.reduce<unknown>((o, k) => (o as Json | undefined)?.[k as string], v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const samplesAt16k = (data: unknown, rate: number): number => Math.round((Buffer.from(str(data), "base64").byteLength / 2) * (16_000 / rate));

const realtimeUser = {
  userStart: (item: string): Json[] => [{ type: "input_audio_buffer.speech_started", item_id: item }],
  userEnd: (item: string): Json[] => [{ type: "input_audio_buffer.speech_stopped", item_id: item }],
  userFinal: (item: string, text: string): Json[] => [{ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: text }],
  wantsAnswer: (): Json[] => [],
  accepted: (): Json[] => [],
  sound: (ref: string, pcm: Int16Array): Json[] => [{ type: "response.output_audio.delta", response_id: ref, delta: b64(pcm) }],
  told: (ref: string, piece: string): Json[] => [{ type: "response.output_audio_transcript.delta", response_id: ref, delta: piece }],
};

const seedOf = (input: unknown): LiveSeed[] => (Array.isArray(input) ? input.map((m) => ({ from: at(m, "role") === "user" ? "user" : "engine", text: str(at(m, "text")) })) : []);

export const DIALECTS: Record<Row, Dialect> = {
  "BOUND-READ": {
    ...realtimeUser,
    row: "BOUND-READ",
    vendor: "openai-realtime",
    adapter: openaiRealtime,
    parallel: true,
    read: (f) => {
      if (f["type"] === "session.update") return { kind: "setup", seed: [] };
      if (f["type"] === "input_audio_buffer.append") return { kind: "mic", samples: samplesAt16k(f["audio"], 24_000) };
      if (f["type"] === "input_audio_buffer.clear") return { kind: "forget" };
      if (f["type"] === "response.cancel") return { kind: "cancel", ref: str(f["response_id"]) };
      if (f["type"] === "response.create") return { kind: "say", text: str(at(f, "response", "input", 0, "content", 0, "text")), tag: str(at(f, "response", "metadata", "engine_tag")) };
      return { kind: "other", type: str(f["type"]) };
    },
    hello: () => [{ type: "session.updated" }],
    userWords: (item, _soFar, piece) => [{ type: "conversation.item.input_audio_transcription.delta", item_id: item, delta: piece }],
    replyStart: (ref, tag) => [{ type: "response.created", response: { id: ref, ...(tag ? { metadata: { engine_tag: tag } } : {}) } }],
    replyEnd: (ref, status) => [{ type: "response.done", response: { id: ref, status } }],
    usage: () => [],
    expired: () => [{ type: "error", error: { code: "session_expired" } }],
  },
  "ORDER-EXACT": {
    ...realtimeUser,
    row: "ORDER-EXACT",
    vendor: "grok-voice",
    adapter: grokVoice,
    parallel: false,
    read: (f) => {
      if (f["type"] === "session.update") return { kind: "setup", seed: [] };
      if (f["type"] === "input_audio_buffer.append") return { kind: "mic", samples: samplesAt16k(f["audio"], 24_000) };
      if (f["type"] === "input_audio_buffer.clear") return { kind: "forget" };
      if (f["type"] === "response.cancel") return { kind: "cancel" };
      if (f["type"] === "conversation.item.create") return { kind: "say", text: str(at(f, "item", "content", 0, "text")) };
      return { kind: "other", type: str(f["type"]) };
    },
    hello: () => [{ type: "session.updated" }],
    userWords: (item, soFar) => [{ type: "conversation.item.input_audio_transcription.updated", item_id: item, transcript: soFar }],
    replyStart: (ref) => [{ type: "response.created", response: { id: ref } }],
    replyEnd: (ref, status) => [{ type: "response.done", response: { id: ref, status } }],
    usage: (usd) => [{ type: "response.done", response: { id: "usage", status: "completed", usage: { billable_audio_seconds: (usd / 0.08) * 60 } } }],
    expired: () => [{ type: "error", error: { type: "max_duration" } }],
  },
  "WINDOW-END": {
    row: "WINDOW-END",
    vendor: "gemini-live",
    adapter: geminiLive,
    parallel: false,
    read: (f) => {
      if ("model" in f) return { kind: "setup", seed: seedOf(f["input"]) };
      if (f["event_type"] === "input.audio.append") return { kind: "mic", samples: samplesAt16k(f["data"], 16_000) };
      if (f["event_type"] === "function_result") return { kind: "say", text: str(f["result"]), answersCall: true };
      if (f["event_type"] === "input.text") return { kind: "say", text: str(f["text"]).replace(/^Say this: /, ""), answersCall: false };
      return { kind: "other", type: str(f["event_type"]) };
    },
    hello: () => [{ event_type: "interaction.created" }],
    userStart: () => [],
    userWords: (_item, _soFar, piece) => [{ event_type: "output.transcript.delta", source: "user", text: piece }],
    userEnd: () => [],
    userFinal: () => [],
    wantsAnswer: (smuggled = "") => [{ event_type: "function_call", call_id: "call-1", name: "ask_engine", arguments: { request: smuggled } }],
    accepted: () => [],
    replyStart: () => [],
    sound: (_ref, pcm) => [{ event_type: "output.audio.append", data: b64(pcm) }],
    told: (_ref, piece) => [{ event_type: "output.transcript.delta", source: "model", text: piece }],
    replyEnd: (_ref, status) => [{ event_type: status === "completed" ? "output.completed" : "output.interrupted" }],
    usage: (usd) => [{ event_type: "usage_update", usage: { audio_in_tokens: 0, audio_out_tokens: usd / (12 / 1_000_000) } }],
    expired: () => [{ event_type: "interaction.requires_reconnection" }],
  },
  "WINDOW-NOEND": {
    row: "WINDOW-NOEND",
    vendor: "gpt-live",
    adapter: gptLive,
    parallel: false,
    read: (f) => {
      if (f["type"] === "session.start") return { kind: "setup", seed: seedOf(at(f, "session", "input")) };
      if (f["type"] === "session.input_audio.append") return { kind: "mic", samples: samplesAt16k(f["audio"], 24_000) };
      if (f["type"] === "session.commentary.append") return { kind: "say", text: str(f["content"]), answersCall: f["delegation_id"] !== null };
      return { kind: "other", type: str(f["type"]) };
    },
    hello: (expiresAt) => [{ type: "session.started", session: { id: "live_1", expires_at: Math.floor(expiresAt / 1_000) } }],
    userStart: () => [],
    userWords: (_item, _soFar, piece) => [{ type: "session.input_transcript.delta", delta: piece }],
    userEnd: () => [],
    userFinal: () => [],
    wantsAnswer: (smuggled = "") => [{ type: "session.delegation.created", delegation: { id: "del_1", target: "client", note: smuggled } }],
    accepted: () => [{ type: "session.commentary.appended" }],
    replyStart: () => [],
    sound: (_ref, pcm) => [{ type: "session.output_audio.delta", delta: b64(pcm) }],
    told: (_ref, piece) => [{ type: "session.output_transcript.delta", delta: piece }],
    replyEnd: () => [],
    usage: (usd) => [{ type: "session.usage.updated", usage: { seconds: (usd / 0.05) * 60 } }],
    expired: () => [{ type: "session.closed", reason: "expired" }],
  },
};
export const ROWS = Object.keys(DIALECTS) as Row[];
