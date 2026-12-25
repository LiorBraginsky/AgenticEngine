import type { AgentProvider } from "./provider.js";
import type { ResolveOpts } from "../secrets/index.js";
import type { MemoryActionPort } from "../memory/index.js";
import type { ConnectorToolPort } from "../connectors/index.js";
import type { EngineToolPort } from "./engine-tools.js";
import { createRoleModelClient, type ModelClient, type ModelLedger, withCostRecording } from "../models/index.js";
import type { AutomaticFacts } from "./system-prompt.js";
import type { OutsideText } from "./outside-text.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

export interface BrainProviderOptions {
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  model?: string;
  modelClient?: ModelClient;
  maxRetries?: number;
  memoryActionPort?: MemoryActionPort;
  connectorToolPort?: ConnectorToolPort;
  engineToolPort?: EngineToolPort;
  rules?: () => readonly string[];
  automaticFacts?: () => AutomaticFacts;
  outsideText?: OutsideText;
  env?: Record<string, string | undefined>;
  ledger?: ModelLedger;
}

export const LLM_PROVIDER_ID = "llm";
export const LLM_PROVIDER_ALIAS = "anthropic-api";

export function createBrainProvider(opts: BrainProviderOptions = {}): AgentProvider {
  const { modelClient, memoryActionPort, connectorToolPort, engineToolPort, rules, automaticFacts, outsideText, ledger, ...transport } = opts;
  const model = modelClient ? withCostRecording(modelClient, "brain") : createRoleModelClient("brain", transport);
  return createLlmAgentProvider({
    id: LLM_PROVIDER_ID,
    model: ledger ? ledger.record(model, { activity: "conversation" }) : model,
    ...(memoryActionPort ? { memoryActionPort } : {}),
    ...(connectorToolPort ? { connectorToolPort } : {}),
    ...(engineToolPort ? { engineToolPort } : {}),
    ...(rules ? { rules } : {}),
    ...(automaticFacts ? { automaticFacts } : {}),
    ...(outsideText ? { outsideText } : {}),
  });
}

let shared: AgentProvider | undefined;
const sharedBrain = (): AgentProvider => (shared ??= createBrainProvider());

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
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return brain.advance(state, inbound, hooks);
  },
};
