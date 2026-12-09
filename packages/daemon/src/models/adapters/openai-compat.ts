/**
 * openai-compat.ts — adapter for OpenAI-compatible Chat Completions servers (Phase 2 S2b):
 * Ollama, LM Studio, DeepSeek, Qwen (DashScope), Kimi, OpenAI itself.
 *
 * Keys: a loopback endpoint needs none. Any other endpoint needs the Keychain account
 * `COMPAT_<ENDPOINT>_API_KEY` (`bun run keychain-set compat:<endpoint>`); an explicit
 * `apiKey` wins. Server quirks live in one table (PROFILES), keyed by the endpoint's
 * profile, so a new server is a new row, not a new branch.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { resolveSecret, type ApiKeyName, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { EndpointConfig, EndpointProfile } from "../config.js";
import type { ModelClient, ModelErrorKind, ModelRef } from "../types.js";
import { STATUS_DETAIL, createAiSdkClient, errorStatus, isConnectionFailure, kindForStatus, type AiSdkVendor } from "./ai-sdk-client.js";
import { stripTaggedBlocks } from "./strip-tagged-blocks.js";
import { withHttpStatusLog } from "./http-status-log.js";
import { LOCAL_STALL, withStallWatch, type StallWatchOptions } from "./stall-watch.js";

export interface OpenAICompatClientOptions {
  /** Silence limits on the HTTP call (tests); defaults in stall-watch.ts. */
  stall?: StallWatchOptions;
  /** The role's model ref (provider openai-compat, with endpoint; `local` for loopback). */
  ref: ModelRef;
  endpoint: EndpointConfig;
  /** Keychain account for a non-loopback endpoint; null for loopback. */
  secret: ApiKeyName | null;
  /** Declare tools (memory actions) for this model. */
  tools: boolean;
  /** Truthy → used verbatim and the resolver is NOT called. */
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes; production uses the global fetch. */
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

interface Profile {
  forcedFinal: NonNullable<AiSdkVendor["forcedFinal"]>;
  /** Chat Completions `reasoning_effort` to send, if any. */
  reasoningEffort?: string;
  /** Remove `<think>` / unparsed `<tool_call>` blocks the server leaves in plain text. */
  stripTaggedBlocks: boolean;
}

const PROFILES: Readonly<Record<EndpointProfile, Profile>> = {
  // Ollama's OpenAI layer has no tool_choice field, so a forced final answer must leave the
  // tools out. Its thinking models (Qwen3) think by default and those tokens count against
  // max_tokens; reasoning_effort "none" maps to think=false.
  // Qwen3 on Ollama may still put reasoning or an unparsed tool call into content.
  ollama: { forcedFinal: "drop_tools", reasoningEffort: "none", stripTaggedBlocks: true },
  // A plain server returns prose as-is: a literal tag in an answer is content.
  generic: { forcedFinal: "tool_choice", stripTaggedBlocks: false },
};

export function classifyOpenAICompatError(err: unknown, endpoint: EndpointConfig): { kind: ModelErrorKind; detail: string } {
  const status = errorStatus(err);
  const kind = kindForStatus(status);
  if (kind === "auth") return { kind, detail: `invalid/missing API key for endpoint "${endpoint.name}"` };
  if (kind) return { kind, detail: STATUS_DETAIL[kind] };
  if (status === 404 || status === 422) return { kind: "bad_request", detail: STATUS_DETAIL.bad_request };
  if (status !== undefined) return { kind: "unavailable", detail: STATUS_DETAIL.unavailable };
  if (isConnectionFailure(err)) {
    return {
      kind: "unavailable",
      detail: endpoint.loopback ? `local model server not reachable at ${endpoint.baseUrl}` : "provider not reachable",
    };
  }
  return { kind: "unavailable", detail: "provider returned an invalid response" };
}

/** Silence limits for an endpoint: a model on this machine gets the wide local limits. */
export function stallLimitsFor(endpoint: EndpointConfig, override?: StallWatchOptions): StallWatchOptions {
  return override ?? (endpoint.loopback ? LOCAL_STALL : {});
}

export function createOpenAICompatModelClient(opts: OpenAICompatClientOptions): ModelClient {
  const { endpoint } = opts;
  const profile = PROFILES[endpoint.profile];
  const providerName = `compat-${endpoint.name}`;
  // The AI SDK reads provider options under the camelCase form of the provider name
  // (same rule as its toCamelCase); the raw name still works but logs a deprecation.
  const optionsKey = providerName.replace(/[_-]([a-z])/g, (_m, c: string) => c.toUpperCase());
  let cached: { key: string | undefined; provider: ReturnType<typeof createOpenAICompatible> } | null = null;

  function resolveKey(): { ok: true; key: string | undefined } | { ok: false; detail: string } {
    if (opts.apiKey) return { ok: true, key: opts.apiKey };
    if (opts.secret === null) return { ok: true, key: undefined };
    const r = resolveSecret(opts.secret, opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  const inner = createAiSdkClient({
    ref: opts.ref,
    capabilities: { tools: opts.tools, streaming: true, promptCaching: false },
    forcedFinal: profile.forcedFinal,
    ...(profile.reasoningEffort ? { providerOptions: { [optionsKey]: { reasoningEffort: profile.reasoningEffort } } } : {}),
    classifyError: (err) => classifyOpenAICompatError(err, endpoint),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    model() {
      const key = resolveKey();
      if (!key.ok) {
        console.error(`[openai-compat-adapter] ${key.detail}`);
        return { ok: false, kind: "auth", detail: key.detail };
      }
      if (!cached || cached.key !== key.key) {
        cached = {
          key: key.key,
          provider: createOpenAICompatible({
            name: providerName,
            baseURL: endpoint.baseUrl,
            includeUsage: true,
            ...(key.key ? { apiKey: key.key } : {}),
            fetch: withHttpStatusLog(providerName, withStallWatch(opts.fetch, stallLimitsFor(endpoint, opts.stall))),
          }),
        };
      }
      return { ok: true, model: cached.provider.chatModel(opts.ref.model) };
    },
  });
  if (!profile.stripTaggedBlocks) return inner;
  return { ref: inner.ref, capabilities: inner.capabilities, stream: (req, signal) => stripTaggedBlocks(inner.stream(req, signal)) };
}
