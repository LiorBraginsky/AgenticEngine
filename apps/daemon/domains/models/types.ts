import type { DataRetention, KeyProblem, RemoteModelEntry, ThinkingLevel } from "@agentic/contracts";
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

export interface ModelThought {
  text: string;
  replay?: VendorReplay;
  afterChars: number;
  afterCalls: number;
}

export type ModelMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ModelToolCall[]; thoughts?: readonly ModelThought[] }
  | { role: "tool"; results: Array<{ callId: string; name: string; content: string }> };

export interface ModelRequest {
  system: string;
  cacheSystem?: boolean;
  fixedSystemChars?: number;
  lastingSystemChars?: number;
  cacheMessages?: boolean;
  messages: ModelMessage[];
  tools?: ModelToolDef[];
  toolChoice?: "auto" | "none";
  maxTokens: number;
  webSearch?: true;
  thinking?: ThinkingLevel;
}

export interface ModelSource {
  url: string;
  title?: string;
}

export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  chargedUsd?: number | null;
  searches?: number | null;
  searchUsd?: number | null;
}

export type ModelStopReason = "end" | "tool_use" | "max_tokens" | "other";

export type ModelErrorKind = "auth" | "rate_limit" | "unavailable" | "bad_request" | "too_long" | "no_credit";

export type ModelEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ModelToolCall }
  | { type: "thought"; thought: ModelThought }
  | ({ type: "source" } & ModelSource)
  | { type: "done"; stopReason: ModelStopReason; usage: ModelUsage }
  | { type: "error"; kind: ModelErrorKind; detail: string };

export interface TaskPlan {
  readonly name: string;
  signInId(): string | undefined;
}

export type ThinkingChoice = "levels" | "always_same" | "unknown";

export interface ModelClient {
  readonly ref: ModelRef;
  readonly capabilities: ModelCapabilities;
  readonly webSearch?: true;
  readonly taskRefusal?: string;
  readonly taskPlan?: TaskPlan;
  readonly thinkingChoice?: (signal?: AbortSignal) => Promise<ThinkingChoice>;
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
}

export type ModelResult =
  | { ok: true; text: string; toolCalls: ModelToolCall[]; stopReason: ModelStopReason; usage: ModelUsage; sources?: ModelSource[]; thoughts?: ModelThought[] }
  | { ok: false; kind: ModelErrorKind; detail: string };

export const UNKNOWN_USAGE: ModelUsage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };

export type VendorModel = Omit<RemoteModelEntry, "free">;

export interface VendorModelList {
  url: string;
  headers(key: string): Record<string, string>;
  read(body: unknown): VendorModel[] | undefined;
  retention?(headers: Headers): DataRetention | undefined;
  refusal(status: number, body: string): KeyProblem | undefined;
  otherKeys?: Readonly<Record<string, string>>;
}
