import { mockProvider } from "./mock-provider.js";
import { LLM_PROVIDER_ALIAS, brainProvider, createBrainProvider } from "./brain-provider.js";
import type { AgentProvider } from "./provider.js";
import type { MemoryActionPort } from "../memory/memory-action-port.js";
import type { ConnectorToolPort } from "../connectors/connector-plane.js";
import type { EngineToolPort } from "./engine-tools.js";

/**
 * Builds and returns the active AgentProvider selected by the LLM_PROVIDER
 * environment variable. Defaults to "mock" when unset or unknown.
 *
 * @param env - Injectable env record (defaults to Bun.env). Tests pass an
 *   explicit object so they never depend on process env.
 * @param deps - ADR-0016 decision 3 DI seam: a `memoryActionPort`, when present,
 *   is threaded into a freshly-constructed llm provider so its `advance()` runs the bounded memory-action
 *   tool loop. Absent ⇒ the byte-identical singleton (no port, no tools[]).
 *   The mock provider is unaffected either way. Phase 3a: `connectorToolPort` likewise
 *   (MCP connector tools, the third plane).
 *
 * Unknown provider IDs log an error and fall back to "mock" — never throw
 * (gotcha #9 spirit: typed-error discipline at the port boundary).
 */
export function buildInjector(
  env?: Record<string, string | undefined>,
  deps?: { memoryActionPort?: MemoryActionPort; connectorToolPort?: ConnectorToolPort; engineToolPort?: EngineToolPort },
): AgentProvider {
  const anthropic =
    deps?.memoryActionPort || deps?.connectorToolPort || deps?.engineToolPort
      ? createBrainProvider({
          ...(deps.memoryActionPort ? { memoryActionPort: deps.memoryActionPort } : {}),
          ...(deps.connectorToolPort ? { connectorToolPort: deps.connectorToolPort } : {}),
          ...(deps.engineToolPort ? { engineToolPort: deps.engineToolPort } : {}),
          ...(env ? { env } : {}),
        })
      : brainProvider; // byte-identical singleton when no port

  const registry = new Map<string, AgentProvider>([
    [mockProvider.id, mockProvider],
    [anthropic.id, anthropic], // "llm": the brain role's model, any vendor
    [LLM_PROVIDER_ALIAS, anthropic],
  ]);

  const requested = (env ?? Bun.env)["LLM_PROVIDER"] ?? "mock";
  const active = registry.get(requested);

  if (!active) {
    console.error(
      `[injector] unknown LLM_PROVIDER='${requested}', falling back to 'mock'`,
    );
    return mockProvider; // graceful default — never throw (gotcha #9 spirit)
  }

  return active;
}
