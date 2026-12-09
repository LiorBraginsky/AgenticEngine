/**
 * openai-compat.ts — adapter for OpenAI-compatible Chat Completions servers (Phase 2 S2b):
 * Ollama, LM Studio, DeepSeek, Qwen (DashScope), Kimi, OpenAI itself.
 *
 * Keys: a loopback endpoint needs none. Any other endpoint needs the Keychain account
 * `COMPAT_<ENDPOINT>_API_KEY` (`bun run keychain-set compat:<endpoint>`); an explicit
 * `apiKey` wins. Tools are declared only when the model is known (or opted in) to handle
 * them. On a loopback endpoint a forced final answer leaves the tools out of the request,
 * because Ollama ignores `tool_choice` (its OpenAI layer has no such field); remote
 * endpoints get tools plus `tool_choice: "none"`.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { resolveSecret, type ApiKeyName, type ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { EndpointConfig } from "../config.js";
import type { ModelClient, ModelErrorKind } from "../types.js";
import { APICallError, RetryError } from "ai";
import { createAiSdkClient, errorStatus } from "./ai-sdk-client.js";
import { stripTaggedBlocks } from "./strip-tagged-blocks.js";

export interface OpenAICompatClientOptions {
  model: string;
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

/** No HTTP response at all: the connection itself failed (refused, reset, DNS). */
function isConnectionFailure(err: unknown): boolean {
  const e = RetryError.isInstance(err) ? err.lastError : err;
  if (APICallError.isInstance(e)) return e.statusCode === undefined;
  return e instanceof TypeError; // fetch rejects with TypeError on a network failure
}

export function classifyOpenAICompatError(err: unknown, endpoint: EndpointConfig): { kind: ModelErrorKind; detail: string } {
  const status = errorStatus(err);
  if (status === 401 || status === 403) return { kind: "auth", detail: `invalid/missing API key for endpoint "${endpoint.name}"` };
  if (status === 429) return { kind: "rate_limit", detail: "rate limited" };
  if (status === 400 || status === 404 || status === 422) return { kind: "bad_request", detail: "provider rejected the request" };
  if (status === undefined && isConnectionFailure(err)) {
    return {
      kind: "unavailable",
      detail: endpoint.loopback ? `local model server not reachable at ${endpoint.baseUrl}` : "provider not reachable",
    };
  }
  if (status === undefined) return { kind: "unavailable", detail: "provider returned an invalid response" };
  return { kind: "unavailable", detail: "provider unavailable" };
}

export function createOpenAICompatModelClient(opts: OpenAICompatClientOptions): ModelClient {
  const { endpoint } = opts;
  let cached: { key: string | undefined; provider: ReturnType<typeof createOpenAICompatible> } | null = null;

  function resolveKey(): { ok: true; key: string | undefined } | { ok: false; detail: string } {
    if (opts.apiKey) return { ok: true, key: opts.apiKey };
    if (opts.secret === null) return { ok: true, key: undefined };
    const r = resolveSecret(opts.secret, opts.resolverOpts);
    return r.ok ? { ok: true, key: r.key } : { ok: false, detail: r.fixHint };
  }

  const providerName = `compat-${endpoint.name}`;
  const inner = createAiSdkClient({
    ref: { provider: "openai-compat", model: opts.model, endpoint: endpoint.name, ...(endpoint.loopback ? { local: true } : {}) },
    capabilities: { tools: opts.tools, streaming: true, promptCaching: false },
    // Local servers (Ollama) ignore tool_choice, so the forced final round sends no tools.
    // Remote APIs honour tool_choice and may reject tool history without declared tools.
    forcedFinal: endpoint.loopback ? "drop_tools" : "tool_choice",
    // Local thinking models (Qwen3 on Ollama) think by default, and those tokens count
    // against max_tokens: a short reply budget would end with no answer. Ollama maps
    // reasoning_effort "none" to think=false.
    ...(endpoint.loopback ? { providerOptions: { [providerName]: { reasoningEffort: "none" } } } : {}),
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
            ...(opts.fetch ? { fetch: opts.fetch } : {}),
          }),
        };
      }
      return { ok: true, model: cached.provider.chatModel(opts.model) };
    },
  });
  return { ref: inner.ref, capabilities: inner.capabilities, stream: (req, signal) => stripTaggedBlocks(inner.stream(req, signal)) };
}
