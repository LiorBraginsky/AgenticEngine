/**
 * One place that turns a role into a ready ModelClient: role config → vendor adapter →
 * cost recording (Phase 2 S1, S2b, S2d). A new vendor adds one entry to BUILDERS.
 */
import type { ModelClient, ModelRole } from "./types.js";
import { createAnthropicModelClient } from "./adapters/anthropic.js";
import { createOpenAICompatModelClient } from "./adapters/openai-compat.js";
import { createGoogleModelClient } from "./adapters/google.js";
import { createOpenAIModelClient } from "./adapters/openai.js";
import { createChatGPTModelClient, type ChatGPTAccessToken } from "./adapters/chatgpt.js";
import { sharedChatGPTTokenSource } from "./chatgpt-auth/shared-source.js";
import { CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem } from "./chatgpt-auth/oauth-item-store.js";
import { decodeRecord } from "./chatgpt-auth/record.js";
import { roleTarget, type RoleTarget, type SupportedProvider } from "./config.js";
import { withCostRecording } from "./cost.js";
import type { StallWatchOptions } from "./adapters/stall-watch.js";
import { resolveSecret, type ResolveOpts } from "../secrets/cloud-secrets.js";

/** Transport options for the role's adapter (tests, probes). `model` overrides the configured model id. */
export interface RoleClientOptions {
  model?: string;
  /** Truthy → used verbatim and the key resolver is NOT called. "" → missing-key error (Anthropic). */
  apiKey?: string;
  resolverOpts?: ResolveOpts;
  fetch?: typeof globalThis.fetch;
  maxRetries?: number;
  timeoutMs?: number;
  stall?: StallWatchOptions;
  /** ChatGPT sign-in token source (tests). Default: the daemon's shared Keychain-backed source. */
  chatgptToken?: ChatGPTAccessToken;
  /** Env to read the role config from (tests). Default Bun.env. */
  env?: Record<string, string | undefined>;
}

type Transport = Omit<RoleClientOptions, "model" | "env">;

const BUILDERS: Readonly<Record<SupportedProvider, (target: RoleTarget, transport: Transport) => ModelClient>> = {
  anthropic: (t, transport) => createAnthropicModelClient({ ...transport, model: t.ref.model }),
  "openai-compat": (t, transport) => {
    if (!t.endpoint) throw new Error("[models] openai-compat target without an endpoint"); // config guarantees one
    return createOpenAICompatModelClient({ ...transport, ref: t.ref, endpoint: t.endpoint, secret: t.secret, tools: t.tools });
  },
  google: (t, transport) => createGoogleModelClient({ ...transport, model: t.ref.model }),
  openai: (t, transport) => createOpenAIModelClient({ ...transport, model: t.ref.model }),
  chatgpt: (t, transport) =>
    createChatGPTModelClient({
      model: t.ref.model,
      accessToken: transport.chatgptToken ?? sharedChatGPTTokenSource(),
      ...(transport.fetch ? { fetch: transport.fetch } : {}),
      ...(transport.maxRetries !== undefined ? { maxRetries: transport.maxRetries } : {}),
      ...(transport.timeoutMs !== undefined ? { timeoutMs: transport.timeoutMs } : {}),
      ...(transport.stall ? { stall: transport.stall } : {}),
    }),
};

/** A role whose config is unusable: every call fails with the config error, nothing is sent. */
function misconfiguredClient(target: RoleTarget, detail: string): ModelClient {
  return {
    ref: target.ref,
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream() {
      yield { type: "error", kind: "bad_request", detail };
    },
  };
}

/** The role's adapter without cost recording (for callers that wrap it themselves). */
export function createRoleBaseClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  const { model, env, ...transport } = opts;
  let target = roleTarget(role, env);
  if (target.configError !== undefined) return misconfiguredClient(target, target.configError);
  if (model) target = { ...target, ref: { ...target.ref, model } };
  return BUILDERS[target.ref.provider as SupportedProvider](target, transport);
}

export function createRoleModelClient(role: ModelRole, opts: RoleClientOptions = {}): ModelClient {
  return withCostRecording(createRoleBaseClient(role, opts), role);
}

/** Can the role's vendor run? A key that resolves, or none needed. Never logs a value. */
export type RoleCredential = { ok: true; apiKey?: string } | { ok: false; fixHint: string };

export function roleCredential(
  role: ModelRole,
  env?: Record<string, string | undefined>,
  resolverOpts?: ResolveOpts,
): RoleCredential {
  const { secret, configError, signIn } = roleTarget(role, env);
  if (configError !== undefined) return { ok: false, fixHint: configError };
  // A sign-in is checked for presence only; the record itself never becomes an `apiKey`.
  if (signIn === "chatgpt") return chatgptSignedIn(resolverOpts);
  if (secret === null) return { ok: true };
  const r = resolveSecret(secret, resolverOpts);
  return r.ok ? { ok: true, apiKey: r.key } : { ok: false, fixHint: r.fixHint };
}

const NOT_SIGNED_IN_HINT = "not signed in to ChatGPT. Fix: bun run --cwd packages/daemon chatgpt-sign-in";
const UNREADABLE_HINT =
  "the ChatGPT sign-in in the Keychain could not be read. Fix: if macOS denied access, choose Always Allow for the agentic-engine CHATGPT_OAUTH items in Keychain Access (or delete them); if the record is damaged, run chatgpt-sign-in again";

function chatgptSignedIn(resolverOpts?: ResolveOpts): RoleCredential {
  const item = chunkedKeychainItem(CHATGPT_OAUTH_ACCOUNT, {
    ...(resolverOpts?.service ? { service: resolverOpts.service } : {}),
    ...(resolverOpts?.keychainGet ? { keychainGet: resolverOpts.keychainGet } : {}),
  });
  const r = item.read();
  if (!r.ok) return { ok: false, fixHint: r.reason === "unreadable" ? UNREADABLE_HINT : NOT_SIGNED_IN_HINT };
  return decodeRecord(r.value) ? { ok: true } : { ok: false, fixHint: NOT_SIGNED_IN_HINT };
}
