/**
 * brain-provider.ts — the brain provider (Phase 2 spec S1, S2b).
 *
 * A thin composition: the generic LlmAgentProvider loop over the `brain` role's
 * ModelClient, whatever vendor serves it (AGENTIC_MODEL_BRAIN). Its id is "llm"; the
 * injector keeps "anthropic-api" as an alias so existing scripts and env keep working.
 */
import type { AgentProvider } from "./provider.js";
import type { ResolveOpts } from "../secrets/index.js";
import type { MemoryActionPort } from "../memory/index.js";
import type { ConnectorToolPort } from "../connectors/index.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createRoleModelClient, type ModelClient, withCostRecording } from "../models/index.js";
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

let shared: AgentProvider | undefined;
/** Built on first use from the env as it is then, once; importing this module does no work. */
const sharedBrain = (): AgentProvider => (shared ??= createBrainProvider());

/**
 * Singleton for injector registration: one stable object whose members forward to the shared
 * brain, built on first use (not at import). Its key resolves lazily on the first model call:
 * macOS Keychain in production, .env in dev (AGENTIC_ENV=dev).
 */
export const brainProvider: AgentProvider = {
  id: LLM_PROVIDER_ID,
  get supportsMemoryActions() {
    return sharedBrain().supportsMemoryActions;
  },
  advance(state, inbound, hooks) {
    let brain: AgentProvider;
    try {
      brain = sharedBrain();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err))); // a build error rejects like any failed turn
    }
    return brain.advance(state, inbound, hooks);
  },
};
