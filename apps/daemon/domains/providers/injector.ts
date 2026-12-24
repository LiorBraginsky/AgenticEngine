import { mockProvider } from "./mock-provider.js";
import { LLM_PROVIDER_ALIAS, brainProvider, createBrainProvider } from "./brain-provider.js";
import type { AgentProvider } from "./provider.js";
import type { MemoryActionPort } from "../memory/index.js";
import type { ConnectorToolPort } from "../connectors/index.js";
import type { ModelLedger } from "../models/index.js";
import type { EngineToolPort } from "./engine-tools.js";

export function buildInjector(
  env: Record<string, string | undefined>,
  deps?: { memoryActionPort?: MemoryActionPort; connectorToolPort?: ConnectorToolPort; engineToolPort?: EngineToolPort; ledger?: ModelLedger },
): AgentProvider {
  const anthropic =
    deps?.memoryActionPort || deps?.connectorToolPort || deps?.engineToolPort || deps?.ledger
      ? createBrainProvider({
          ...(deps.memoryActionPort ? { memoryActionPort: deps.memoryActionPort } : {}),
          ...(deps.connectorToolPort ? { connectorToolPort: deps.connectorToolPort } : {}),
          ...(deps.engineToolPort ? { engineToolPort: deps.engineToolPort } : {}),
          ...(deps.ledger ? { ledger: deps.ledger } : {}),
          env,
        })
      : brainProvider;

  const registry = new Map<string, AgentProvider>([
    [mockProvider.id, mockProvider],
    [anthropic.id, anthropic],
    [LLM_PROVIDER_ALIAS, anthropic],
  ]);

  const requested = env["LLM_PROVIDER"] ?? "mock";
  const active = registry.get(requested);

  if (!active) {
    console.error(
      `[injector] unknown LLM_PROVIDER='${requested}', falling back to 'mock'`,
    );
    return mockProvider;
  }

  return active;
}
