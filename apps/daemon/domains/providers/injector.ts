import { mockProvider } from "./mock-provider.js";
import { LLM_PROVIDER_ALIAS, brainProvider, createBrainProvider, type BrainProviderOptions } from "./brain-provider.js";
import type { AgentProvider } from "./provider.js";

export function buildInjector(
  env: Record<string, string | undefined>,
  deps?: Pick<BrainProviderOptions, "memoryActionPort" | "connectorToolPort" | "engineToolPort" | "rules" | "automaticFacts" | "outsideText" | "ledger">,
): AgentProvider {
  const anthropic =
    deps?.memoryActionPort || deps?.connectorToolPort || deps?.engineToolPort || deps?.ledger
      ? createBrainProvider({ ...deps, env })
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
