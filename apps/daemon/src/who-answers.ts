import { type ModelRef, roleTarget } from "../domains/models/index.js";
import type { AgentProvider } from "../domains/providers/index.js";

export function describeBrain(p: AgentProvider, fixed: ModelRef | undefined, env: Parameters<typeof roleTarget>[1]): string | null {
  if (p.id === "mock") return null;
  if (fixed) return `${fixed.provider}:${fixed.model}`;
  const t = roleTarget("brain", env);
  return t.configError ? `unconfigured (${t.configError})` : `${t.ref.provider}:${t.ref.model}${t.ref.endpoint ? `@${t.ref.endpoint}` : ""}`;
}
