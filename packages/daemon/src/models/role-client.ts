/**
 * One place that turns a role into a ready ModelClient: role config → vendor adapter →
 * cost recording (Phase 2 S1, S2b).
 */
import type { ModelClient, ModelRole } from "./types.js";
import { createAnthropicModelClient } from "./adapters/anthropic.js";
import { createOpenAICompatModelClient } from "./adapters/openai-compat.js";
import { roleTarget } from "./config.js";
import { withCostRecording } from "./cost.js";
import type { ResolveOpts } from "../secrets/cloud-secrets.js";

/** Transport options for the role's adapter (tests, probes). `model` overrides the configured model id. */
export interface RoleClientOptions {
  model?: string;
  /** Truthy → used verbatim and the key resolver is NOT called. "" → missing-key error (Anthropic). */
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  /** Env to read the role config from (tests). Default Bun.env. */
  env?: Record<string, string | undefined>;
}

/** The role's adapter without cost recording (for callers that wrap it themselves). */
export function createRoleBaseClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  const { model, env, ...transport } = opts;
  const target = roleTarget(role, env);
  const modelId = model ?? target.ref.model;
  return target.vendor === "anthropic"
      ? createAnthropicModelClient({ ...transport, model: modelId })
      : createOpenAICompatModelClient({
          ...transport,
          model: modelId,
          endpoint: target.endpoint,
          secret: target.secret,
          tools: target.tools,
        });
}

export function createRoleModelClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  return withCostRecording(createRoleBaseClient(role, opts), role);
}
