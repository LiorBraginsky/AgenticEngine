/**
 * brain-provider.ts — the brain provider (Phase 2 spec S1, S2b).
 *
 * A thin composition: the generic LlmAgentProvider loop over the `brain` role's
 * ModelClient, whatever vendor serves it (AGENTIC_MODEL_BRAIN). Its id is "llm"; the
 * injector keeps "anthropic-api" as an alias so existing scripts and env keep working.
 */
import type { AgentProvider } from "./provider.js";
import type { ResolveOpts } from "../secrets/cloud-secrets.js";
import type { MemoryActionPort } from "../memory/memory-action-port.js";
import type { ModelClient } from "../models/types.js";
import type { ConnectorToolPort } from "../connectors/connector-plane.js";
import type { EngineToolPort } from "./engine-tools.js";
import { withCostRecording } from "../models/cost.js";
import { createRoleModelClient } from "../models/role-client.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

export interface BrainProviderOptions {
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
  /** Phase 3a D3 DI seam: connector tools (third plane). */
  connectorToolPort?: ConnectorToolPort;
  /** Engine's own tools (spec engine-claude-code-tool). */
  engineToolPort?: EngineToolPort;
  /** Env the brain role is read from. Default Bun.env. */
  env?: Record<string, string | undefined>;
}

export const LLM_PROVIDER_ID = "llm";
/** Older LLM_PROVIDER value, still accepted (spec S2 terms). */
export const LLM_PROVIDER_ALIAS = "anthropic-api";

export function createBrainProvider(opts: BrainProviderOptions = {}): AgentProvider {
  const { modelClient, memoryActionPort, connectorToolPort, engineToolPort, ...transport } = opts;
  return createLlmAgentProvider({
    id: LLM_PROVIDER_ID,
    model: modelClient ? withCostRecording(modelClient, "brain") : createRoleModelClient("brain", transport),
    ...(memoryActionPort ? { memoryActionPort } : {}),
    ...(connectorToolPort ? { connectorToolPort } : {}),
    ...(engineToolPort ? { engineToolPort } : {}),
  });
}

/**
 * Singleton for injector registration. Resolves ANTHROPIC_API_KEY lazily on the
 * first call: macOS Keychain in production, .env in dev (AGENTIC_ENV=dev).
 */
export const brainProvider: AgentProvider = createBrainProvider();
