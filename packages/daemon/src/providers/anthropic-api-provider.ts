/**
 * anthropic-api-provider.ts — the brain on Anthropic (Phase 2 spec S1).
 *
 * Since S1 this is a thin composition: the generic LlmAgentProvider loop over the
 * Anthropic ModelClient adapter. The id stays "anthropic-api" so LLM_PROVIDER and
 * existing scripts keep working; S2 generalizes selection to per-role config.
 */
import type { AgentProvider } from "./provider.js";
import type { ResolveOpts } from "../secrets/cloud-secrets.js";
import type { MemoryActionPort } from "../memory/memory-action-port.js";
import type { ModelClient } from "../models/types.js";
import { createAnthropicModelClient } from "../models/adapters/anthropic.js";
import { withCostRecording } from "../models/cost.js";
import { roleModelRef } from "../models/config.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

export { formatShowTextEnvelopes, formatErrorEnd } from "./llm-agent-provider.js";
export { classifyAnthropicError } from "../models/adapters/anthropic.js";

export interface AnthropicProviderOptions {
  /** Truthy → used verbatim (resolver NOT called). "" → missing-key failure, no network call. */
  apiKey?: string;
  /** Injected resolver options for unit tests (e.g. fake Keychain getter). */
  resolverOpts?: ResolveOpts;
  /** HTTP seam for tests and probes: replaces the global fetch inside the adapter. */
  fetch?: typeof globalThis.fetch;
  /** Model id; default from the `brain` role config (AGENTIC_MODEL_BRAIN). */
  model?: string;
  /** Inject a ready ModelClient instead (any provider). Overrides apiKey/fetch/model. */
  modelClient?: ModelClient;
  /** SDK retries on 429/5xx. Default 2. Tests pass 0. */
  maxRetries?: number;
  /** ADR-0016 decision 3 DI seam: present ⇒ tools declared + bounded tool loop. */
  memoryActionPort?: MemoryActionPort;
}

export function createAnthropicApiProvider(opts: AnthropicProviderOptions = {}): AgentProvider {
  const client =
    opts.modelClient ??
    createAnthropicModelClient({
      model: opts.model ?? roleModelRef("brain").model,
      ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
      ...(opts.resolverOpts ? { resolverOpts: opts.resolverOpts } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    });
  return createLlmAgentProvider({
    id: "anthropic-api",
    model: withCostRecording(client, "brain"),
    ...(opts.memoryActionPort ? { memoryActionPort: opts.memoryActionPort } : {}),
  });
}

/**
 * Singleton for injector registration. Resolves ANTHROPIC_API_KEY lazily on the
 * first call: macOS Keychain in production, .env in dev (AGENTIC_ENV=dev).
 */
export const anthropicApiProvider: AgentProvider = createAnthropicApiProvider();
