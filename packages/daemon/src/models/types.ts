/**
 * Model layer types (ADR-0019; Phase 2 spec S1).
 *
 * These are the ONLY model types the rest of the Engine sees. No vendor SDK type
 * (Anthropic, OpenAI, Vercel AI SDK) may appear here or leak through: adapters
 * under `./adapters/` translate to and from them.
 */

/** A role the Engine asks for; config maps each role to a provider + model. */
export type ModelRole = "brain" | "fast" | "memory";

/** Which provider and model serve a role, e.g. { provider: "anthropic", model: "claude-sonnet-4-6" }. */
export interface ModelRef {
  provider: string;
  model: string;
  /** Named endpoint for vendors that need one (`openai-compat:qwen3:8b@ollama` → "ollama"). */
  endpoint?: string;
  /** The model runs on this machine (a loopback endpoint): its cost is 0. */
  local?: boolean;
}

/** What a model can do. Features check these, never a provider id (ADR-0019 §3). */
export interface ModelCapabilities {
  tools: boolean;
  streaming: boolean;
  promptCaching: boolean;
}

/** A tool the model may call. `inputSchema` is plain JSON Schema (object type). */
export interface ModelToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  /** Raw arguments as the model produced them. Untrusted: the caller schema-parses. */
  input: unknown;
  /**
   * Opaque data the adapter needs back when this call is replayed in a later request of the
   * same turn (e.g. Gemini's thought signature). Callers pass the call through unchanged and
   * never read or persist this field.
   */
  replay?: VendorReplay;
}

/** Opaque per-vendor data; only the adapter that produced it reads it. */
export type VendorReplay = Readonly<Record<string, unknown>>;

export type ModelMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ModelToolCall[] }
  | { role: "tool"; results: Array<{ callId: string; name: string; content: string }> };

export interface ModelRequest {
  system: string;
  /** Ask the provider to cache the system prompt where it supports caching. */
  cacheSystem?: boolean;
  messages: ModelMessage[];
  tools?: ModelToolDef[];
  /** "none" keeps `tools` declared but forbids calling them (forced final answer). */
  toolChoice?: "auto" | "none";
  maxTokens: number;
}

export interface ModelUsage {
  /** Uncached input tokens (cache reads and writes are counted separately). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type ModelStopReason = "end" | "tool_use" | "max_tokens" | "other";

export type ModelErrorKind = "auth" | "rate_limit" | "unavailable" | "bad_request";

export type ModelEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ModelToolCall }
  | { type: "done"; stopReason: ModelStopReason; usage: ModelUsage }
  | { type: "error"; kind: ModelErrorKind; detail: string };

/**
 * One model behind one role. `stream` NEVER throws: every failure arrives as a
 * single typed `error` event, after which the stream ends.
 */
export interface ModelClient {
  readonly ref: ModelRef;
  readonly capabilities: ModelCapabilities;
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
}

/** A whole (non-streamed) reply, collected from a stream by `complete()`. */
export type ModelResult =
  | { ok: true; text: string; toolCalls: ModelToolCall[]; stopReason: ModelStopReason; usage: ModelUsage }
  | { ok: false; kind: ModelErrorKind; detail: string };

export const ZERO_USAGE: ModelUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
