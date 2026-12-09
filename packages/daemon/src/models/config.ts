/**
 * Role → model config (ADR-0019 §1; Phase 2 spec S1, S2b).
 *
 * Env vars only (a settings file comes later); defaults equal the pre-S1 hardcoded
 * models. Wired today: `brain` (AGENTIC_MODEL_BRAIN) and `memory` (AGENTIC_MODEL_MEMORY,
 * the smart distiller); `fast` has no consumer yet.
 *
 * Model ref: `vendor:model[@endpoint]`, split at the FIRST ":" and the LAST "@"
 * (model ids may contain ":", e.g. `qwen3:8b`). `openai-compat` needs an endpoint whose
 * base URL comes from `AGENTIC_PROVIDER_<ENDPOINT>_BASE_URL`.
 */
import type { ModelRef, ModelRole } from "./types.js";
import type { ApiKeyName } from "../secrets/cloud-secrets.js";

export const DEFAULT_ROLE_MODELS: Readonly<Record<ModelRole, ModelRef>> = {
  brain: { provider: "anthropic", model: "claude-sonnet-4-6" },
  fast: { provider: "anthropic", model: "claude-haiku-5-5" },
  memory: { provider: "anthropic", model: "claude-haiku-5-5" },
};

/** Vendors that can be built today. S2c adds chatgpt, S2d google. */
export const SUPPORTED_PROVIDERS = ["anthropic", "openai-compat"] as const;
export type SupportedProvider = (typeof SUPPORTED_PROVIDERS)[number];

function isSupportedProvider(p: string): p is SupportedProvider {
  return (SUPPORTED_PROVIDERS as readonly string[]).includes(p);
}

/**
 * Models known to handle our memory tools (tool calling + forced final answer). A model
 * enters only after the tool probe and eval pass on it (spec S2b); none has yet.
 * Unknown models run without tools unless AGENTIC_MODEL_TOOLS=1 opts in.
 */
export const OPENAI_COMPAT_TOOL_MODELS: ReadonlySet<string> = new Set<string>();

/** A named OpenAI-compatible endpoint (Ollama, LM Studio, DeepSeek, …). */
export interface EndpointConfig {
  name: string;
  baseUrl: string;
  /** 127.0.0.1 or [::1]: no key needed, cost 0. */
  loopback: boolean;
}

/** Everything needed to build the client for one role. */
export type RoleTarget =
  | { ref: ModelRef; vendor: "anthropic"; secret: ApiKeyName }
  | { ref: ModelRef; vendor: "openai-compat"; endpoint: EndpointConfig; secret: ApiKeyName | null; tools: boolean };

const ENV_VAR: Readonly<Record<ModelRole, string>> = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
};

const VENDOR = /^[a-z0-9-]+$/;
const MODEL_ID = /^[A-Za-z0-9._/:-]+$/;
const ENDPOINT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

type Parsed<T> = { ok: true; value: T } | { ok: false; detail: string };

/** Parse `vendor:model[@endpoint]`. Pure; no env access. */
export function parseModelRef(raw: string): Parsed<ModelRef> {
  const colon = raw.indexOf(":");
  if (colon <= 0) return { ok: false, detail: "expected vendor:model" };
  const provider = raw.slice(0, colon);
  let model = raw.slice(colon + 1);
  let endpoint: string | undefined;
  const at = model.lastIndexOf("@");
  if (at !== -1) {
    endpoint = model.slice(at + 1);
    model = model.slice(0, at);
    if (!ENDPOINT_NAME.test(endpoint)) return { ok: false, detail: "endpoint name must be lowercase letters, digits, '-'" };
  }
  if (!VENDOR.test(provider) || !MODEL_ID.test(model)) return { ok: false, detail: "expected vendor:model" };
  if (!isSupportedProvider(provider)) return { ok: false, detail: "unsupported provider" };
  if (provider === "anthropic" && endpoint !== undefined) return { ok: false, detail: "anthropic takes no @endpoint" };
  if (provider === "openai-compat" && endpoint === undefined) {
    return { ok: false, detail: "openai-compat needs @endpoint (e.g. openai-compat:qwen3:8b@ollama)" };
  }
  return { ok: true, value: endpoint === undefined ? { provider, model } : { provider, model, endpoint } };
}

/** `ollama` → `AGENTIC_PROVIDER_OLLAMA_BASE_URL`. */
export function endpointBaseUrlVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
}

/** `ollama` → `COMPAT_OLLAMA_API_KEY` (the Keychain account `keychain-set compat:ollama` writes). */
export function endpointSecretName(name: string): ApiKeyName {
  return `COMPAT_${name.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

/**
 * A base URL is accepted only if it is https (any host) or http on a loopback IP literal.
 * `localhost` is rejected (spec S2 terms: it can resolve off-machine). No credentials,
 * query or fragment in the URL.
 */
export function parseBaseUrl(raw: string): Parsed<{ url: string; loopback: boolean }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, detail: "not a URL" };
  }
  if (u.username || u.password) return { ok: false, detail: "credentials in the URL are not allowed" };
  if (u.search || u.hash) return { ok: false, detail: "query or fragment not allowed" };
  const loopback = LOOPBACK_HOSTS.has(u.hostname);
  if (u.protocol === "https:") return { ok: true, value: { url: u.href.replace(/\/$/, ""), loopback } };
  if (u.protocol === "http:" && loopback) return { ok: true, value: { url: u.href.replace(/\/$/, ""), loopback } };
  return { ok: false, detail: "must be https://, or http:// on 127.0.0.1 or [::1]" };
}

function endpointConfig(name: string, env: Record<string, string | undefined>): Parsed<EndpointConfig> {
  const v = endpointBaseUrlVar(name);
  const raw = env[v];
  if (raw === undefined || raw === "") return { ok: false, detail: `${v} is not set` };
  const parsed = parseBaseUrl(raw);
  if (!parsed.ok) return { ok: false, detail: `${v}: ${parsed.detail}` };
  return { ok: true, value: { name, baseUrl: parsed.value.url, loopback: parsed.value.loopback } };
}

const loggedConfigErrors = new Set<string>();

/** Tests only: let the same config error log again. */
export function _resetConfigErrorLog(): void {
  loggedConfigErrors.clear();
}

function defaultTarget(role: ModelRole): RoleTarget {
  return { ref: DEFAULT_ROLE_MODELS[role], vendor: "anthropic", secret: "ANTHROPIC_API_KEY" };
}

/**
 * What serves a role. An unset value gives the default; an invalid value (bad ref, missing
 * or unsafe base URL) logs a named error and falls back to the default. Never throws:
 * config is untrusted input.
 */
export function roleTarget(role: ModelRole, env: Record<string, string | undefined> = Bun.env): RoleTarget {
  const raw = env[ENV_VAR[role]];
  if (raw === undefined || raw === "") return defaultTarget(role);
  const fail = (detail: string): RoleTarget => {
    const line = `[models] ignoring ${ENV_VAR[role]}: ${detail}; using default`;
    // Several builders read the same role at startup: report each bad value once.
    const key = `${ENV_VAR[role]}\u0000${raw}\u0000${detail}`;
    if (!loggedConfigErrors.has(key)) {
      loggedConfigErrors.add(key);
      console.error(line);
    }
    return defaultTarget(role);
  };
  const parsed = parseModelRef(raw);
  if (!parsed.ok) return fail(parsed.detail);
  const ref = parsed.value;
  if (ref.provider === "anthropic") return { ref, vendor: "anthropic", secret: "ANTHROPIC_API_KEY" };

  const name = ref.endpoint ?? "";
  const ep = endpointConfig(name, env);
  if (!ep.ok) return fail(ep.detail);
  return {
    ref: { ...ref, ...(ep.value.loopback ? { local: true } : {}) },
    vendor: "openai-compat",
    endpoint: ep.value,
    secret: ep.value.loopback ? null : endpointSecretName(name),
    tools: OPENAI_COMPAT_TOOL_MODELS.has(ref.model) || env["AGENTIC_MODEL_TOOLS"] === "1",
  };
}

/** The model for a role (see roleTarget). */
export function roleModelRef(role: ModelRole, env: Record<string, string | undefined> = Bun.env): ModelRef {
  return roleTarget(role, env).ref;
}

/** The secret a role's vendor needs, or null when none is (a loopback endpoint). */
export function roleSecretName(role: ModelRole, env: Record<string, string | undefined> = Bun.env): ApiKeyName | null {
  return roleTarget(role, env).secret;
}
