/**
 * Role → model config (ADR-0019 §1; Phase 2 spec S1).
 *
 * S1 reads dev-style env vars only; defaults equal the pre-S1 hardcoded models, so
 * S1 changes no behavior. S2 adds the settings file and per-provider keys.
 * Wired today: `brain` (AGENTIC_MODEL_BRAIN) and `memory` (AGENTIC_MODEL_MEMORY, the
 * smart distiller); `fast` has no consumer yet.
 */
import { z } from "zod";
import type { ModelRef, ModelRole } from "./types.js";
import type { ApiKeyName } from "../secrets/cloud-secrets.js";

export const DEFAULT_ROLE_MODELS: Readonly<Record<ModelRole, ModelRef>> = {
  brain: { provider: "anthropic", model: "claude-sonnet-4-6" },
  fast: { provider: "anthropic", model: "claude-haiku-5-5" },
  memory: { provider: "anthropic", model: "claude-haiku-5-5" },
};

/** Providers S1 can build. S2 adds openai-compatible and google. */
export const SUPPORTED_PROVIDERS = ["anthropic"] as const;
export type SupportedProvider = (typeof SUPPORTED_PROVIDERS)[number];

/** The Keychain secret each vendor needs (S2a). S2b adds keyless loopback endpoints. */
export const VENDOR_SECRET: Readonly<Record<SupportedProvider, ApiKeyName>> = {
  anthropic: "ANTHROPIC_API_KEY",
};

function isSupportedProvider(p: string): p is SupportedProvider {
  return (SUPPORTED_PROVIDERS as readonly string[]).includes(p);
}

/** The secret a role's vendor needs. roleModelRef only yields supported providers. */
export function roleSecretName(role: ModelRole, env: Record<string, string | undefined> = Bun.env): ApiKeyName {
  const { provider } = roleModelRef(role, env);
  if (!isSupportedProvider(provider)) throw new Error(`[models] no secret mapping for provider "${provider}"`);
  return VENDOR_SECRET[provider];
}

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
  .refine((r) => isSupportedProvider(r.provider), "unsupported provider");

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
