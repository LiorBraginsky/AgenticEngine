import type { ModelClient, ModelRole } from "./types.js";
import { chatConnection } from "./adapters/chat/index.js";
import type { ChatGPTAccessToken } from "./adapters/chatgpt.js";
import { roleTarget, type RoleTarget } from "./config.js";
import { withCostRecording } from "./cost.js";
import type { StallWatchOptions } from "./adapters/stall-watch.js";
import { resolveSecret, type ResolveOpts } from "../secrets/index.js";

export interface RoleClientOptions {
  model?: string;
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
  chatgptToken?: ChatGPTAccessToken;
  env?: Record<string, string | undefined>;
}

function misconfiguredClient(target: RoleTarget, detail: string): ModelClient {
  return {
    ref: target.ref,
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream() {
      yield { type: "error", kind: "bad_request", detail };
    },
  };
}

export function createRoleBaseClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  const { model, env, ...transport } = opts;
  let target = roleTarget(role, env);
  const connection = chatConnection(target.ref.provider);
  if (target.configError !== undefined || !connection) return misconfiguredClient(target, target.configError ?? "unsupported provider");
  if (model) target = { ...target, ref: { ...target.ref, model } };
  return connection.create(target, transport);
}

export function createRoleModelClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  return withCostRecording(createRoleBaseClient(role, opts), role);
}

export type RoleCredential = { ok: true; apiKey?: string } | { ok: false; fixHint: string };

export function roleCredential(
  role: ModelRole,
  env?: Record<string, string | undefined>,
  resolverOpts?: ResolveOpts,
): RoleCredential {
  const { secret, configError, signIn } = roleTarget(role, env);
  if (configError !== undefined) return { ok: false, fixHint: configError };
  const access = signIn === undefined ? undefined : chatConnection(signIn)?.access;
  if (access?.kind === "sign-in") return access.check(resolverOpts);
  if (secret === null) return { ok: true };
  const r = resolveSecret(secret, resolverOpts);
  return r.ok ? { ok: true, apiKey: r.key } : { ok: false, fixHint: r.fixHint };
}
