import { APICallError, RetryError, ToolChoiceViolationError, jsonSchema, streamText, tool, type LanguageModel, type LanguageModelUsage, type ModelMessage as AiMessage, type SystemModelMessage, type ToolSet } from "ai";
import { findStallError } from "./stall-watch.js";
import { SourceList, type SearchReport, type VendorSearch } from "./web-search.js";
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
  TaskPlan,
} from "../types.js";

export type ProviderOptions = Record<string, Record<string, unknown>>;

export interface AiSdkVendor {
  ref: ModelRef;
  capabilities: ModelCapabilities;
  model(): { ok: true; model: LanguageModel } | { ok: false; kind: ModelErrorKind; detail: string };
  providerOptions?: ProviderOptions;
  cacheOptions?: ProviderOptions;
  classifyError(err: unknown): { kind: ModelErrorKind; detail: string };
  onKeyRefused?: () => void;
  maxRetries?: number;
  timeoutMs?: number;
  forcedFinal?: "tool_choice" | "drop_tools";
  reasoning?: "none" | "minimal" | "low" | "medium" | "high";
  replayToolCallMetadata?: boolean;
  outputHeadroomTokens?: number;
  chargedUsd?(rawUsage: unknown): number | undefined;
  search?: VendorSearch;
  taskRefusal?: string;
  taskPlan?: TaskPlan;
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

function cachedSystem(req: ModelRequest, cache: ProviderOptions): SystemModelMessage[] {
  const fixed = req.system.slice(0, req.fixedSystemChars);
  const changing = req.system.slice(fixed.length);
  return [
    { role: "system", content: fixed, providerOptions: cache as never },
    ...(changing === "" ? [] : [{ role: "system" as const, content: changing }]),
  ];
}

function withCachedEnd(messages: AiMessage[], cache: ProviderOptions): AiMessage[] {
  return messages.map((m, i) => (i === messages.length - 1 ? { ...m, providerOptions: cache as never } : m));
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
    ...(vendor.search ? { webSearch: true } : {}),
    ...(vendor.taskRefusal ? { taskRefusal: vendor.taskRefusal } : {}),
    ...(vendor.taskPlan ? { taskPlan: vendor.taskPlan } : {}),
    async *stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
      const search = req.webSearch ? vendor.search : undefined;
      if (req.webSearch && !search) {
        yield { type: "error", kind: "bad_request", detail: "this model has no web search" };
        return;
      }
      const built = vendor.model();
      if (!built.ok) {
        yield { type: "error", kind: built.kind, detail: built.detail };
        return;
      }
      const cache = vendor.cacheOptions;
      const messages = toAiMessages(req.messages, vendor.replayToolCallMetadata === true);
      const deadline = AbortSignal.timeout(vendor.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      const forcedFinal = req.toolChoice === "none";
      const sendTools = !search && (req.tools?.length ?? 0) > 0 && !(forcedFinal && vendor.forcedFinal === "drop_tools");
      const providerOptions = search?.providerOptions ?? vendor.providerOptions;
      try {
        const result = streamText({
          model: built.model,
          instructions: req.cacheSystem && cache ? cachedSystem(req, cache) : req.system,
          messages: req.cacheMessages && cache ? withCachedEnd(messages, cache) : messages,
          ...(sendTools ? { tools: toAiTools(req.tools ?? []) } : {}),
          ...(sendTools && req.toolChoice === "none" ? { toolChoice: "none" as const } : {}),
          ...(search?.tools ? { tools: search.tools } : {}),
          ...(search?.required ? { toolChoice: "required" as const } : {}),
          maxOutputTokens: req.maxTokens + (vendor.outputHeadroomTokens ?? 0),
          ...(vendor.reasoning ? { reasoning: vendor.reasoning } : {}),
          maxRetries: vendor.maxRetries ?? 2,
          onError: () => {},
          abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
          ...(providerOptions ? { providerOptions: providerOptions as never } : {}),
        });
        let violatedNone = false;
        let toolCallSeen = false;
        let textSoFar = false;
        let newTextBlock = false;
        let chargedUsd: number | undefined;
        const sources = new SourceList();
        const searchResults: unknown[] = [];
        let searchFailure: { error: unknown } | undefined;
        let report: SearchReport = { searches: null, usd: null };
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-start":
              if (!search) newTextBlock = textSoFar;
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
            case "source": {
              const source = search && part.sourceType === "url" ? sources.add(part.url, part.title) : undefined;
              if (source) yield { type: "source", ...source };
              break;
            }
            case "tool-result":
              if (part.providerExecuted) searchResults.push(part.output);
              newTextBlock = textSoFar;
              break;
            case "tool-error":
              if (part.providerExecuted) searchFailure = { error: part.error };
              newTextBlock = textSoFar;
              break;
            case "tool-call":
              if (search) break;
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
                violatedNone = !search;
                break;
              }
              yield deadline.aborted
                ? { type: "error", kind: "unavailable", detail: TIMEOUT_DETAIL }
                : { type: "error", ...classify(vendor, part.error) };
              return;
            case "finish-step":
              chargedUsd = vendor.chargedUsd?.(part.usage.raw);
              if (!search) break;
              report = search.report({ usage: part.usage.raw, metadata: part.providerMetadata, toolResults: searchResults });
              for (const found of report.sources ?? []) {
                const source = sources.add(found.url, found.title);
                if (source) yield { type: "source", ...source };
              }
              break;
            case "finish":
              if (searchFailure && sources.empty) {
                const kind = search?.failureKind?.(searchFailure.error) ?? "unavailable";
                yield { type: "error", kind, detail: "the provider could not search the web" };
                return;
              }
              yield {
                type: "done",
                stopReason:
                  search?.pausedReason !== undefined && part.rawFinishReason === search.pausedReason
                    ? "other"
                    : violatedNone || (toolCallSeen && part.finishReason === "stop")
                      ? "tool_use"
                      : toStopReason(part.finishReason),
                usage: {
                  ...toUsage(part.totalUsage),
                  ...(chargedUsd !== undefined ? { chargedUsd } : {}),
                  ...(search ? { searches: report.searches, searchUsd: report.usd } : {}),
                },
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
