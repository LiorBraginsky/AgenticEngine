import { APICallError, RetryError, ToolChoiceViolationError, jsonSchema, streamText, tool, type LanguageModel, type LanguageModelUsage, type ModelMessage as AiMessage, type ToolSet } from "ai";
import { cachedRequest } from "./cached-request.js";
import { logRefusal } from "./refusal-log.js";
import { findStallError } from "./stall-watch.js";
import { DEEPER_HEADROOM_TOKENS, DEEPER_PATIENCE, type DeeperEfforts, type DeeperLevel, type Effort } from "./thinking.js";
import { SourceList, type SearchReport, type VendorSearch } from "./web-search.js";
import { UNKNOWN_USAGE } from "../types.js";
import type {
  ModelCapabilities,
  ModelClient,
  ModelErrorKind,
  ModelEvent,
  ModelMessage,
  ModelRef,
  ModelRequest,
  ModelStopReason,
  ModelThought,
  ModelToolDef,
  ModelUsage,
  TaskPlan,
  VendorReplay,
} from "../types.js";

export type ProviderOptions = Record<string, Record<string, unknown>>;

export interface AiSdkVendor {
  ref: ModelRef;
  capabilities: ModelCapabilities;
  model(patience: number): { ok: true; model: LanguageModel } | { ok: false; kind: ModelErrorKind; detail: string };
  providerOptions?: ProviderOptions;
  cacheOptions?: ProviderOptions;
  systemInMessages?: boolean;
  classifyError(err: unknown): { kind: ModelErrorKind; detail: string };
  onKeyRefused?: () => void;
  maxRetries?: number;
  timeoutMs?: number;
  forcedFinal?: "tool_choice" | "drop_tools";
  reasoning?: Effort;
  deeper?: (signal?: AbortSignal) => Promise<DeeperEfforts | "always_same" | undefined>;
  effortOptions?: (effort: Effort) => ProviderOptions;
  replayToolCallMetadata?: boolean;
  messageThought?(metadata: unknown): ProviderOptions | undefined;
  outputHeadroomTokens?: number;
  chargedUsd?(rawUsage: unknown): number | null | undefined;
  search?: VendorSearch;
  taskRefusal?: string;
  taskPlan?: TaskPlan;
}

globalThis.AI_SDK_LOG_WARNINGS = ({ warnings }) => {
  for (const w of warnings) console.warn(`[llm] AI SDK warning: ${w.type}${"feature" in w ? ` ${w.feature}` : ""}`);
};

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

const thoughtPart = (t: ModelThought) => ({ type: "reasoning" as const, text: t.text, ...(t.replay ? { providerOptions: t.replay as ProviderOptions as never } : {}) });

const thoughtParts = (thoughts: readonly ModelThought[], afterCalls: number) => thoughts.filter((t) => t.afterCalls === afterCalls).map(thoughtPart);

function wordsAndThoughts(content: string, thoughts: readonly ModelThought[]) {
  const words = (from: number, to?: number) => {
    const text = content.slice(from, to);
    return text === "" || (to !== undefined && text.trim() === "") ? [] : [{ type: "text" as const, text }];
  };
  const among = thoughts.filter((t) => t.afterCalls === 0);
  return [...among.flatMap((t, i) => [...words(among[i - 1]?.afterChars ?? 0, t.afterChars), thoughtPart(t)]), ...words(among.at(-1)?.afterChars ?? 0)];
}

function toAiMessages(messages: ModelMessage[], replay: boolean, thoughtsOnMessage: boolean): AiMessage[] {
  return messages.map((m): AiMessage => {
    if (m.role === "user") return { role: "user", content: m.content };
    if (m.role === "assistant") {
      if (!m.toolCalls?.length) return { role: "assistant", content: m.content };
      const thoughts = thoughtsOnMessage ? [] : (m.thoughts ?? []);
      const whole = thoughtsOnMessage ? m.thoughts?.[0]?.replay : undefined;
      return {
        role: "assistant",
        content: [
          ...wordsAndThoughts(m.content, thoughts),
          ...m.toolCalls.flatMap((c, i) => [
            {
              type: "tool-call" as const,
              toolCallId: c.id,
              toolName: c.name,
              input: c.input,
              ...(replay && c.replay ? { providerOptions: c.replay as ProviderOptions as never } : {}),
            },
            ...thoughtParts(thoughts, i + 1),
          ]),
        ],
        ...(whole ? { providerOptions: whole as ProviderOptions as never } : {}),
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

const replayOf = (part: { providerMetadata?: unknown }): Pick<ModelThought, "replay"> =>
  part.providerMetadata ? { replay: part.providerMetadata as VendorReplay } : {};

function classify(vendor: AiSdkVendor, err: unknown): { kind: ModelErrorKind; detail: string } {
  const stall = findStallError(err);
  if (stall) return { kind: "unavailable", detail: stall.message };
  const classified = vendor.classifyError(err);
  logRefusal(vendor.ref.provider, unwrapRetry(err), classified.kind);
  if (classified.kind === "auth") vendor.onKeyRefused?.();
  return classified;
}

interface Deeper {
  level: DeeperLevel;
  effort: Effort;
  maxOutputTokens: number;
  hasThought: boolean;
}

const levelsRefused = new Set<string>();
const thoughtsRefused = new WeakSet<ModelThought>();

const thoughtsIn = (req: ModelRequest): ModelThought[] => req.messages.flatMap((m) => (m.role === "assistant" ? (m.thoughts ?? []) : []));

const withThoughts = (req: ModelRequest, keep: (thought: ModelThought) => boolean): ModelRequest => ({
  ...req,
  messages: req.messages.map((m) => (m.role === "assistant" && m.thoughts ? { ...m, thoughts: m.thoughts.filter(keep) } : m)),
});

export function createAiSdkClient(vendor: AiSdkVendor): ModelClient {
  const { deeper } = vendor;
  const modelKey = JSON.stringify([vendor.ref.provider, vendor.ref.endpoint, vendor.ref.model]);
  const deeperFor = async ({ thinking: level, webSearch }: ModelRequest, signal?: AbortSignal): Promise<Deeper | undefined> => {
    if (level === undefined || level === "quick" || webSearch || levelsRefused.has(modelKey)) return undefined;
    const efforts = await deeper?.(signal);
    return efforts === undefined || efforts === "always_same" ? undefined : { level, effort: efforts[level], maxOutputTokens: efforts.maxOutputTokens ?? Infinity, hasThought: false };
  };
  return {
    ref: vendor.ref,
    capabilities: vendor.capabilities,
    ...(vendor.search ? { webSearch: true } : {}),
    ...(vendor.taskRefusal ? { taskRefusal: vendor.taskRefusal } : {}),
    ...(vendor.taskPlan ? { taskPlan: vendor.taskPlan } : {}),
    ...(deeper
      ? {
          async thinkingChoice(signal?: AbortSignal) {
            if (levelsRefused.has(modelKey)) return "always_same";
            const efforts = await deeper(signal);
            if (efforts === undefined) return "unknown";
            return efforts === "always_same" ? efforts : "levels";
          },
        }
      : {}),
    async *stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent> {
      const asked = await deeperFor(req, signal);
      const plain = withThoughts(req, () => false);
      if (asked === undefined) {
        yield* streamOnce(vendor, plain, signal);
        return;
      }
      const thinking = withThoughts(req, (t) => !thoughtsRefused.has(t));
      const thoughts = thoughtsIn(thinking);
      const attempts: { req: ModelRequest; asked?: Deeper; refused?: (why: ModelErrorKind) => void }[] = [
        ...(thoughts.length > 0 ? [{ req: thinking, asked, refused: () => thoughts.forEach((t) => thoughtsRefused.add(t)) }] : []),
        { req: plain, asked, refused: (why) => void (why === "bad_request" && levelsRefused.add(modelKey)) },
        { req: plain },
      ];
      let failed: { kind: ModelErrorKind; refused: (why: ModelErrorKind) => void } | undefined;
      for (const attempt of attempts) {
        let begun = false;
        let again = false;
        for await (const ev of streamOnce(vendor, attempt.req, signal, attempt.asked)) {
          const refusal = ev.type === "error" && (ev.kind === "bad_request" || ev.kind === "too_long") ? ev.kind : undefined;
          if (!begun && !asked.hasThought && attempt.refused && refusal) {
            failed = { kind: refusal, refused: attempt.refused };
            again = true;
            break;
          }
          if (!begun && ev.type !== "error") failed?.refused(failed.kind);
          begun = true;
          yield ev;
        }
        if (!again) return;
      }
    },
  };
}

async function* streamOnce(vendor: AiSdkVendor, req: ModelRequest, signal: AbortSignal | undefined, asked?: Deeper): AsyncIterable<ModelEvent> {
  const search = req.webSearch ? vendor.search : undefined;
  if (req.webSearch && !search) {
    yield { type: "error", kind: "bad_request", detail: "this model has no web search" };
    return;
  }
  const patience = asked ? DEEPER_PATIENCE[asked.level] : 1;
  const built = vendor.model(patience);
  if (!built.ok) {
    yield { type: "error", kind: built.kind, detail: built.detail };
    return;
  }
  const cache = vendor.cacheOptions;
  const messages = toAiMessages(req.messages, vendor.replayToolCallMetadata === true, vendor.messageThought !== undefined);
  const deadline = AbortSignal.timeout((vendor.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS) * patience);
  const forcedFinal = req.toolChoice === "none";
  const sendTools = !search && (req.tools?.length ?? 0) > 0 && !(forcedFinal && vendor.forcedFinal === "drop_tools");
  const providerOptions = search?.providerOptions ?? (asked && vendor.effortOptions ? vendor.effortOptions(asked.effort) : vendor.providerOptions);
  const reasoning = asked && !vendor.effortOptions ? asked.effort : vendor.reasoning;
  const headroom = Math.max(vendor.outputHeadroomTokens ?? 0, asked ? DEEPER_HEADROOM_TOKENS[asked.level] : 0);
  try {
    const result = streamText({
      model: built.model,
      ...(cache ? cachedRequest(req, messages, cache, vendor.systemInMessages === true) : { instructions: req.system, messages }),
      ...(sendTools ? { tools: toAiTools(req.tools ?? []) } : {}),
      ...(sendTools && req.toolChoice === "none" ? { toolChoice: "none" as const } : {}),
      ...(search?.tools ? { tools: search.tools } : {}),
      ...(search?.required ? { toolChoice: "required" as const } : {}),
      maxOutputTokens: Math.min(req.maxTokens + headroom, Math.max(asked?.maxOutputTokens ?? Infinity, req.maxTokens)),
      ...(reasoning ? { reasoning } : {}),
      maxRetries: vendor.maxRetries ?? 2,
      onError: () => {},
      abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      ...(providerOptions ? { providerOptions: providerOptions as never } : {}),
    });
    let violatedNone = false;
    let callsSeen = 0;
    let chars = 0;
    const thinking = new Map<string, ModelThought>();
    let textSoFar = false;
    let newTextBlock = false;
    let chargedUsd: number | null | undefined;
    let reported = false;
    const sources = new SourceList();
    const searchResults: unknown[] = [];
    let searchFailure: { error: unknown } | undefined;
    let report: SearchReport = { searches: null, usd: null };
    for await (const part of result.fullStream) {
      switch (part.type) {
        case "reasoning-start":
          if (!asked) break;
          asked.hasThought = true;
          thinking.set(part.id, { text: "", afterChars: chars, afterCalls: callsSeen, ...replayOf(part) });
          break;
        case "reasoning-delta": {
          const thought = thinking.get(part.id);
          if (thought) Object.assign(thought, { text: thought.text + part.text }, replayOf(part));
          break;
        }
        case "reasoning-end": {
          const thought = thinking.get(part.id);
          thinking.delete(part.id);
          if (thought && !vendor.messageThought) yield { type: "thought", thought: { ...thought, ...replayOf(part) } };
          break;
        }
        case "text-start":
          if (!search) newTextBlock = textSoFar;
          break;
        case "text-delta":
          if (!part.text) break;
          if (newTextBlock) yield { type: "text", delta: "\n\n" };
          chars += (newTextBlock ? 2 : 0) + part.text.length;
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
          callsSeen++;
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
          reported = part.usage.raw !== undefined;
          chargedUsd = vendor.chargedUsd?.(part.usage.raw);
          if (asked) {
            const replay = vendor.messageThought?.(part.providerMetadata);
            if (replay) yield { type: "thought", thought: { text: "", afterChars: 0, afterCalls: 0, replay } };
          }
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
                : violatedNone || (callsSeen > 0 && part.finishReason === "stop")
                  ? "tool_use"
                  : toStopReason(part.finishReason),
            usage: {
              ...(reported ? toUsage(part.totalUsage) : UNKNOWN_USAGE),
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
}
