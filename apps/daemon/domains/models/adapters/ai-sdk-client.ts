import { APICallError, RetryError, ToolChoiceViolationError, jsonSchema, streamText, tool, type LanguageModel, type LanguageModelUsage, type ModelMessage as AiMessage, type ToolSet } from "ai";
import { findStallError } from "./stall-watch.js";
import type {
  ModelCapabilities,
  ModelClient,
  ModelErrorKind,
  ModelEvent,
  ModelMessage,
  ModelRef,
  ModelRequest,
  ModelStopReason,
  ModelToolDef,
  ModelUsage,
} from "../types.js";

export type ProviderOptions = Record<string, Record<string, unknown>>;

export interface AiSdkVendor {
  ref: ModelRef;
  capabilities: ModelCapabilities;
  model(): { ok: true; model: LanguageModel } | { ok: false; kind: ModelErrorKind; detail: string };
  providerOptions?: ProviderOptions;
  systemCacheOptions?: ProviderOptions;
  classifyError(err: unknown): { kind: ModelErrorKind; detail: string };
  onKeyRefused?: () => void;
  maxRetries?: number;
  timeoutMs?: number;
  forcedFinal?: "tool_choice" | "drop_tools";
  reasoning?: "none" | "minimal" | "low" | "medium" | "high";
  replayToolCallMetadata?: boolean;
  outputHeadroomTokens?: number;
  chargedUsd?(rawUsage: unknown): number | undefined;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 600_000;
const TIMEOUT_DETAIL = "provider timed out";

export function unwrapRetry(err: unknown): unknown {
  return RetryError.isInstance(err) ? err.lastError : err;
}

export function errorStatus(err: unknown): number | undefined {
  const e = unwrapRetry(err);
  return APICallError.isInstance(e) ? e.statusCode : undefined;
}

export function isConnectionFailure(err: unknown): boolean {
  const e = unwrapRetry(err);
  if (APICallError.isInstance(e)) return e.statusCode === undefined;
  return e instanceof TypeError;
}

export const STATUS_DETAIL: Readonly<Record<ModelErrorKind, string>> = {
  auth: "invalid/missing API key",
  rate_limit: "rate limited",
  bad_request: "provider rejected the request",
  unavailable: "provider unavailable",
  too_long: "the request is too long for this model",
  no_credit: "the provider account is out of credit or reached its spending limit",
};

export function kindForStatus(status: number | undefined): ModelErrorKind | undefined {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 400) return "bad_request";
  return undefined;
}

function toAiMessages(messages: ModelMessage[], replay: boolean): AiMessage[] {
  return messages.map((m): AiMessage => {
    if (m.role === "user") return { role: "user", content: m.content };
    if (m.role === "assistant") {
      if (!m.toolCalls?.length) return { role: "assistant", content: m.content };
      return {
        role: "assistant",
        content: [
          ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
          ...m.toolCalls.map((c) => ({
            type: "tool-call" as const,
            toolCallId: c.id,
            toolName: c.name,
            input: c.input,
            ...(replay && c.replay ? { providerOptions: c.replay as ProviderOptions as never } : {}),
          })),
        ],
      };
    }
    return {
      role: "tool",
      content: m.results.map((r) => ({
        type: "tool-result" as const,
        toolCallId: r.callId,
        toolName: r.name,
        output: { type: "text" as const, value: r.content },
      })),
    };
  });
}

function toAiTools(tools: ModelToolDef[]): ToolSet {
  const set: ToolSet = {};
  for (const t of tools) {
    set[t.name] = tool({ description: t.description, inputSchema: jsonSchema(t.inputSchema) });
  }
  return set;
}

function toStopReason(finishReason: string): ModelStopReason {
  if (finishReason === "stop") return "end";
  if (finishReason === "tool-calls") return "tool_use";
  if (finishReason === "length") return "max_tokens";
  return "other";
}

function toUsage(u: LanguageModelUsage): ModelUsage {
  const inputTokens = u.inputTokenDetails.noCacheTokens ?? u.inputTokens ?? null;
  const notReported = inputTokens === null ? null : 0;
  return {
    inputTokens,
    outputTokens: u.outputTokens ?? null,
    cacheReadTokens: u.inputTokenDetails.cacheReadTokens ?? notReported,
    cacheWriteTokens: u.inputTokenDetails.cacheWriteTokens ?? notReported,
  };
}

function classify(vendor: AiSdkVendor, err: unknown): { kind: ModelErrorKind; detail: string } {
  const stall = findStallError(err);
  if (stall) return { kind: "unavailable", detail: stall.message };
  const classified = vendor.classifyError(err);
  if (classified.kind === "auth") vendor.onKeyRefused?.();
  return classified;
}

export function createAiSdkClient(vendor: AiSdkVendor): ModelClient {
  return {
    ref: vendor.ref,
    capabilities: vendor.capabilities,
    async *stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
      const built = vendor.model();
      if (!built.ok) {
        yield { type: "error", kind: built.kind, detail: built.detail };
        return;
      }
      const useCache = req.cacheSystem === true && vendor.systemCacheOptions !== undefined;
      const deadline = AbortSignal.timeout(vendor.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      const forcedFinal = req.toolChoice === "none";
      const sendTools = (req.tools?.length ?? 0) > 0 && !(forcedFinal && vendor.forcedFinal === "drop_tools");
      try {
        const result = streamText({
          model: built.model,
          instructions: useCache
            ? { role: "system", content: req.system, providerOptions: vendor.systemCacheOptions as never }
            : req.system,
          messages: toAiMessages(req.messages, vendor.replayToolCallMetadata === true),
          ...(sendTools ? { tools: toAiTools(req.tools ?? []) } : {}),
          ...(sendTools && req.toolChoice === "none" ? { toolChoice: "none" as const } : {}),
          maxOutputTokens: req.maxTokens + (vendor.outputHeadroomTokens ?? 0),
          ...(vendor.reasoning ? { reasoning: vendor.reasoning } : {}),
          maxRetries: vendor.maxRetries ?? 2,
          onError: () => {},
          abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
          ...(vendor.providerOptions ? { providerOptions: vendor.providerOptions as never } : {}),
        });
        let violatedNone = false;
        let toolCallSeen = false;
        let textSoFar = false;
        let newTextBlock = false;
        let chargedUsd: number | undefined;
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-start":
              newTextBlock = textSoFar;
              break;
            case "text-delta":
              if (!part.text) break;
              if (newTextBlock) yield { type: "text", delta: "\n\n" };
              newTextBlock = false;
              textSoFar = true;
              yield { type: "text", delta: part.text };
              break;
            case "abort":
              yield deadline.aborted
                ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
                : { type: "error", kind: "unavailable", detail: "request aborted" };
              return;
            case "tool-call":
              if (!sendTools && part.dynamic === true && part.invalid === true) break;
              toolCallSeen = true;
              yield {
                type: "tool_call",
                call: {
                  id: part.toolCallId,
                  name: part.toolName,
                  input: part.input,
                  ...(vendor.replayToolCallMetadata && part.providerMetadata ? { replay: part.providerMetadata } : {}),
                },
              };
              break;
            case "error":
              if (ToolChoiceViolationError.isInstance(part.error)) {
                violatedNone = true;
                break;
              }
              yield deadline.aborted
                ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
                : { type: "error", ...classify(vendor, part.error) };
              return;
            case "finish-step":
              chargedUsd = vendor.chargedUsd?.(part.usage.raw);
              break;
            case "finish":
              yield {
                type: "done",
                stopReason:
                  violatedNone || (toolCallSeen && part.finishReason === "stop") ? "tool_use" : toStopReason(part.finishReason),
                usage: { ...toUsage(part.totalUsage), ...(chargedUsd !== undefined ? { chargedUsd } : {}) },
              };
              break;
            default:
              break;
          }
        }
      } catch (err: unknown) {
        yield deadline.aborted
          ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
          : { type: "error", ...classify(vendor, err) };
      }
    },
  };
}
