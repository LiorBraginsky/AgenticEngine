/**
 * One place that turns a role into a ready ModelClient (Phase 2 S1): role config →
 * provider adapter → cost recording. S2 adds provider dispatch and per-provider keys here.
 */
import type { ModelClient, ModelRole } from "./types.js";
import { createAnthropicModelClient, type AnthropicClientOptions } from "./adapters/anthropic.js";
import { roleModelRef } from "./config.js";
import { withCostRecording } from "./cost.js";

/** Transport options for the role's adapter; `model` overrides the role config. */
export type RoleClientOptions = Omit<AnthropicClientOptions, "model"> & { model?: string };

export function createRoleModelClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  // roleModelRef only yields "anthropic" until S2 adds other providers.
  const { model, ...transport } = opts;
  const client = createAnthropicModelClient({ ...transport, model: model ?? roleModelRef(role).model });
  return withCostRecording(client, role);
}
