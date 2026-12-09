/**
 * Role → model config (ADR-0019 §1; Phase 2 spec S1).
 *
 * S1 reads dev-style env vars only; defaults equal the pre-S1 hardcoded models, so
 * S1 changes no behavior. S2 adds the settings file and per-provider keys.
 * Wired today: `brain` (AGENTIC_MODEL_BRAIN). The memory distiller moves onto this
 * config in the next S1 PR; `fast` has no consumer yet.
 */
import { z } from "zod";
import type { ModelRef, ModelRole } from "./types.js";

export const DEFAULT_ROLE_MODELS: Readonly<Record<ModelRole, ModelRef>> = {
  brain: { provider: "anthropic", model: "claude-sonnet-4-6" },
  fast: { provider: "anthropic", model: "claude-haiku-5-5" },
  memory: { provider: "anthropic", model: "claude-haiku-5-5" },
};

/** Providers S1 can build. S2 adds openai-compatible and google. */
export const SUPPORTED_PROVIDERS = ["anthropic"] as const;

const ENV_VAR: Readonly<Record<ModelRole, string>> = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
};

const RefString = z
  .string()
  .regex(/^[a-z0-9-]+:[A-Za-z0-9._/-]+$/, "expected provider:model")
  .transform((s): ModelRef => {
    const i = s.indexOf(":");
    return { provider: s.slice(0, i), model: s.slice(i + 1) };
  })
  .refine((r) => (SUPPORTED_PROVIDERS as readonly string[]).includes(r.provider), "unsupported provider");

/**
 * The model for a role. An unset value gives the default; an invalid value logs
 * a named error and falls back to the default (never throws — config is untrusted input).
 */
export function roleModelRef(role: ModelRole, env: Record<string, string | undefined> = Bun.env): ModelRef {
  const raw = env[ENV_VAR[role]];
  if (raw === undefined || raw === "") return DEFAULT_ROLE_MODELS[role];
  const parsed = RefString.safeParse(raw);
  if (!parsed.success) {
    console.error(`[models] ignoring ${ENV_VAR[role]}: ${parsed.error.issues[0]?.message ?? "invalid"}; using default`);
    return DEFAULT_ROLE_MODELS[role];
  }
  return parsed.data;
}
