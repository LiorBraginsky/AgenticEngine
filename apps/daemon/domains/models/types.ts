export type ModelRole = "brain" | "fast" | "memory";

export interface ModelRef {
  provider: string;
  model: string;
  endpoint?: string;
  local?: boolean;
}

export interface ModelCapabilities {
  tools: boolean;
  streaming: boolean;
  promptCaching: boolean;
}

export interface ModelToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  input: unknown;
  replay?: VendorReplay;
}

export type VendorReplay = Readonly<Record<string, unknown>>;

export type ModelMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ModelToolCall[] }
  | { role: "tool"; results: Array<{ callId: string; name: string; content: string }> };

export interface ModelRequest {
  system: string;
  cacheSystem?: boolean;
  messages: ModelMessage[];
  tools?: ModelToolDef[];
  toolChoice?: "auto" | "none";
  maxTokens: number;
}

export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  chargedUsd?: number;
}

export type ModelStopReason = "end" | "tool_use" | "max_tokens" | "other";

export type ModelErrorKind = "auth" | "rate_limit" | "unavailable" | "bad_request" | "too_long" | "no_credit";

export type ModelEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ModelToolCall }
  | { type: "done"; stopReason: ModelStopReason; usage: ModelUsage }
  | { type: "error"; kind: ModelErrorKind; detail: string };

export interface ModelClient {
  readonly ref: ModelRef;
  readonly capabilities: ModelCapabilities;
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
}

export type ModelResult =
  | { ok: true; text: string; toolCalls: ModelToolCall[]; stopReason: ModelStopReason; usage: ModelUsage }
  | { ok: false; kind: ModelErrorKind; detail: string };

export const UNKNOWN_USAGE: ModelUsage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
