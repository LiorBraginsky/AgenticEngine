/**
 * ai-sdk-client.ts — wraps a Vercel AI SDK language model as our ModelClient
 * (ADR-0019 §2; Phase 2 spec S1, decision D2).
 *
 * The ONLY place (with its vendor siblings in this folder) that imports `ai`.
 * Nothing from the AI SDK crosses `ModelClient`: requests and events are mapped
 * to and from our own types here.
 */
import { APICallError, RetryError, ToolChoiceViolationError, jsonSchema, streamText, tool, type LanguageModel, type ModelMessage as AiMessage, type ToolSet } from "ai";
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
} from "../types.js";

/** JSON value type the AI SDK accepts in provider options. */
export type ProviderOptions = Record<string, Record<string, unknown>>;

/** How a vendor adapter plugs into the generic client. */
export interface AiSdkVendor {
  ref: ModelRef;
  capabilities: ModelCapabilities;
  /** Build the AI SDK model, or explain why it cannot (e.g. no key). Called once per request. */
  model(): { ok: true; model: LanguageModel } | { ok: false; kind: ModelErrorKind; detail: string };
  /** Provider options sent on every request (e.g. Anthropic `thinking`). */
  providerOptions?: ProviderOptions;
  /** Provider options that mark the system prompt cacheable, when the vendor supports it. */
  systemCacheOptions?: ProviderOptions;
  /** Map a thrown SDK error to a typed kind + a user-safe detail (no secrets, no raw body). */
  classifyError(err: unknown): { kind: ModelErrorKind; detail: string };
  /** Retries on 429/5xx inside the SDK. Default 2 (the vendors' SDK default). */
  maxRetries?: number;
  /** Whole-request deadline, retries included. Default DEFAULT_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * How a forced final answer (`toolChoice: "none"`) is sent. "tool_choice" (default) keeps
   * the tools and sends tool_choice none. "drop_tools" leaves the tools out of that request,
   * for servers that ignore tool_choice (Ollama's OpenAI-compatible API does).
   */
  forcedFinal?: "tool_choice" | "drop_tools";
  /** The SDK's model-independent reasoning level, mapped per model by the provider. Default: provider default. */
  reasoning?: "none" | "minimal" | "low" | "medium" | "high";
  /**
   * Carry each tool call's provider metadata in `ModelToolCall.replay` and send it back when
   * the call is replayed. For vendors that reject a replayed call without it (Gemini 3+
   * thought signatures).
   */
  replayToolCallMetadata?: boolean;
  /**
   * Tokens added to `maxTokens` on the wire, for vendors that count thinking against the
   * output limit (Gemini): the reply itself keeps the budget the caller asked for.
   */
  outputHeadroomTokens?: number;
}

/**
 * Backstop on one whole request. Silence is caught much earlier by the stall watch
 * (stall-watch.ts: no first byte in 20 s, or no chunk for 60 s); this only stops a request
 * that keeps streaming without end, so a long but active answer is not cut (owner, 2026-12-09).
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 600_000;
const TIMEOUT_DETAIL = "provider timed out";

/** The last attempt's error when the SDK retried, else the error itself. */
export function unwrapRetry(err: unknown): unknown {
  return RetryError.isInstance(err) ? err.lastError : err;
}

/** HTTP status of an AI SDK call error, unwrapping a RetryError. */
export function errorStatus(err: unknown): number | undefined {
  const e = unwrapRetry(err);
  return APICallError.isInstance(e) ? e.statusCode : undefined;
}

/** No HTTP response at all: the connection itself failed (refused, reset, DNS). */
export function isConnectionFailure(err: unknown): boolean {
  const e = unwrapRetry(err);
  if (APICallError.isInstance(e)) return e.statusCode === undefined;
  return e instanceof TypeError; // fetch rejects with TypeError on a network failure
}

/** User-safe detail for each shared kind (no body, no key). */
export const STATUS_DETAIL: Readonly<Record<ModelErrorKind, string>> = {
  auth: "invalid/missing API key",
  rate_limit: "rate limited",
  bad_request: "provider rejected the request",
  unavailable: "provider unavailable",
};

/** The error kinds every vendor shares by HTTP status; undefined → the adapter decides. */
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
    // No `execute`: the Engine runs tools itself, so the SDK stops at each tool call.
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


/** A silent provider (stall watch) is reported as such for every vendor; anything else is the vendor's call. */
function classify(vendor: AiSdkVendor, err: unknown): { kind: ModelErrorKind; detail: string } {
  const stall = findStallError(err);
  return stall ? { kind: "unavailable", detail: stall.message } : vendor.classifyError(err);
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
          // The SDK's default onError prints the raw error, which carries the full request
          // body (prompt + memory). Errors are handled from the stream below instead.
          onError: () => {},
          abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
          ...(vendor.providerOptions ? { providerOptions: vendor.providerOptions as never } : {}),
        });
        let violatedNone = false;
        let toolCallSeen = false;
        let textSoFar = false;
        let newTextBlock = false;
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-start":
              newTextBlock = textSoFar;
              break;
            case "text-delta":
              if (!part.text) break;
              // Separate text blocks (e.g. around a dropped tool call) instead of gluing them.
              if (newTextBlock) yield { type: "text", delta: "\n\n" };
              newTextBlock = false;
              textSoFar = true;
              yield { type: "text", delta: part.text };
              break;
            case "abort":
              // The SDK ends an aborted stream with an "abort" part and no "finish".
              yield deadline.aborted
                ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
                : { type: "error", kind: "unavailable", detail: "request aborted" };
              return;
            case "tool-call":
              // A call to a tool this request did not declare (forced final without tools):
              // nothing may run it, and its raw input never reaches the dispatcher.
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
              // toolChoice "none" forced a final answer but the model still produced a
              // tool call: keep the text, drop the call (same as the pre-S1 loop did).
              if (ToolChoiceViolationError.isInstance(part.error)) {
                violatedNone = true;
                break;
              }
              yield deadline.aborted
                ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
                : { type: "error", ...classify(vendor, part.error) };
              return;
            case "finish": {
              const u = part.totalUsage;
              yield {
                type: "done",
                // Some servers (Ollama versions) report "stop" alongside tool calls.
                stopReason:
                  violatedNone || (toolCallSeen && part.finishReason === "stop") ? "tool_use" : toStopReason(part.finishReason),
                usage: {
                  inputTokens: u.inputTokenDetails?.noCacheTokens ?? u.inputTokens ?? 0,
                  outputTokens: u.outputTokens ?? 0,
                  cacheReadTokens: u.inputTokenDetails?.cacheReadTokens ?? 0,
                  cacheWriteTokens: u.inputTokenDetails?.cacheWriteTokens ?? 0,
                },
              };
              break;
            }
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
