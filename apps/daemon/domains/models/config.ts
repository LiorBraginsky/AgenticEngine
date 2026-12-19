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
import { hostEnv } from "@agentic/kernel";
import type { ModelRef, ModelRole } from "./types.js";
import { COMPAT_ENDPOINT_NAME, compatSecretName, type ApiKeyName } from "../secrets/index.js";

export const DEFAULT_ROLE_MODELS: Readonly<Record<ModelRole, ModelRef>> = {
  // Newest Sonnet (cheaper and newer than 4.6 in cost.ts); default since 2026-12-10, see the decision log.
  brain: { provider: "anthropic", model: "claude-sonnet-5-5" },
  fast: { provider: "anthropic", model: "claude-haiku-5-5" },
  memory: { provider: "anthropic", model: "claude-haiku-5-5" },
};

/** Vendors that can be built today. `chatgpt` = the user's ChatGPT plan through sign-in (S2c). */
export const SUPPORTED_PROVIDERS = ["anthropic", "openai", "openai-compat", "google", "chatgpt"] as const;
export type SupportedProvider = (typeof SUPPORTED_PROVIDERS)[number];

function isSupportedProvider(p: string): p is SupportedProvider {
  return (SUPPORTED_PROVIDERS as readonly string[]).includes(p);
}

/**
 * Per-vendor config rules: the one table a new vendor adds a row to. A vendor without an
 * endpoint has one fixed Keychain account; an endpoint vendor's key depends on the endpoint.
 */
type VendorRule =
  | { endpoint: "none"; secret: ApiKeyName }
  /** Signed in, no API key: the credential is the ChatGPT sign-in record, never passed as a key. */
  | { endpoint: "none"; credential: "chatgpt-sign-in" }
  | { endpoint: "required" };

const VENDOR_RULES: Readonly<Record<SupportedProvider, VendorRule>> = {
  anthropic: { endpoint: "none", secret: "ANTHROPIC_API_KEY" },
  openai: { endpoint: "none", secret: "OPENAI_API_KEY" },
  "openai-compat": { endpoint: "required" },
  google: { endpoint: "none", secret: "GOOGLE_API_KEY" },
  chatgpt: { endpoint: "none", credential: "chatgpt-sign-in" },
};

/**
 * Models declared tool-capable by hand (spec S2b); none today. Three things can turn tools on
 * for an OpenAI-compatible model: this table, AGENTIC_MODEL_TOOLS=1, or the local server saying
 * the model can call tools (see models/tool-support.ts, spec S2 amendment 2026-12-11).
 * AGENTIC_MODEL_TOOLS=0 keeps them off whatever the server says.
 */
export const OPENAI_COMPAT_TOOL_MODELS: ReadonlySet<string> = new Set<string>([
  // A router's ids for models that call tools (its model list says so, read 2026-12-19).
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-haiku-5.5",
  "openai/gpt-6.2-sol",
]);

/**
 * Server quirks of an OpenAI-compatible endpoint. `ollama`: ignores tool_choice and thinks
 * by default. `generic`: plain Chat Completions. Picked by AGENTIC_PROVIDER_<EP>_PROFILE,
 * else the endpoint's own name when it is a profile, else `generic`.
 */
export const ENDPOINT_PROFILES = ["ollama", "generic"] as const;
export type EndpointProfile = (typeof ENDPOINT_PROFILES)[number];

/** A named OpenAI-compatible endpoint (Ollama, LM Studio, DeepSeek, …). */
export interface EndpointConfig {
  name: string;
  baseUrl: string;
  /** 127.0.0.1 or [::1]: no key needed, cost 0. */
  loopback: boolean;
  profile: EndpointProfile;
  /** The user said models on this server call tools (set only when on). */
  tools?: true;
}

/** Everything needed to build the client for one role. `endpoint` is set exactly when the vendor needs one. */
export interface RoleTarget {
  ref: ModelRef;
  endpoint?: EndpointConfig;
  /** Keychain account to read, or null when no key is needed (a loopback endpoint, a sign-in). */
  secret: ApiKeyName | null;
  /** The vendor authenticates with the ChatGPT sign-in record instead of a key. */
  signIn?: "chatgpt";
  /** Declare tools (memory actions) to this model. */
  tools: boolean;
  /**
   * Set when the role's config is present but unusable. The role then fails with this
   * detail instead of falling back to another vendor: a user who configured a local model
   * must never have prompts silently sent to the cloud (owner, 2026-12-09).
   */
  configError?: string;
}

/** The ref of a role whose config is unusable: it names no real model and costs nothing. */
export const UNCONFIGURED_REF: ModelRef = { provider: "unconfigured", model: "unconfigured" };

const ENV_VAR: Readonly<Record<ModelRole, string>> = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
};

const VENDOR = /^[a-z0-9-]+$/;
const MODEL_ID = /^[A-Za-z0-9._/:-]+$/;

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
    if (!COMPAT_ENDPOINT_NAME.test(endpoint)) return { ok: false, detail: "endpoint name must be lowercase letters, digits, '-'" };
  }
  if (!VENDOR.test(provider) || !MODEL_ID.test(model)) return { ok: false, detail: "expected vendor:model" };
  if (!isSupportedProvider(provider)) return { ok: false, detail: "unsupported provider" };
  const rule = VENDOR_RULES[provider].endpoint;
  if (rule === "none" && endpoint !== undefined) return { ok: false, detail: `${provider} takes no @endpoint` };
  if (rule === "required" && endpoint === undefined) {
    return { ok: false, detail: `${provider} needs @endpoint (e.g. openai-compat:qwen3:8b@ollama)` };
  }
  return { ok: true, value: endpoint === undefined ? { provider, model } : { provider, model, endpoint } };
}

/** `ollama` → `AGENTIC_PROVIDER_OLLAMA_BASE_URL`. */
export function endpointBaseUrlVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
}

/** `ollama` → `AGENTIC_PROVIDER_OLLAMA_TOOLS`: "1" when the user said this server's models call tools. */
export function endpointToolsVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_TOOLS`;
}

/** `ollama` → `AGENTIC_PROVIDER_OLLAMA_PROFILE`. */
export function endpointProfileVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_PROFILE`;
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
  if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) {
    return { ok: true, value: { url: u.href.replace(/\/$/, ""), loopback } };
  }
  return { ok: false, detail: "must be https://, or http:// on 127.0.0.1 or [::1]" };
}

function isProfile(p: string): p is EndpointProfile {
  return (ENDPOINT_PROFILES as readonly string[]).includes(p);
}

function endpointConfig(name: string, env: Record<string, string | undefined>): Parsed<EndpointConfig> {
  const v = endpointBaseUrlVar(name);
  const raw = env[v];
  if (raw === undefined || raw === "") return { ok: false, detail: `${v} is not set` };
  const parsed = parseBaseUrl(raw);
  if (!parsed.ok) return { ok: false, detail: `${v}: ${parsed.detail}` };
  const pv = endpointProfileVar(name);
  const rawProfile = env[pv] || (isProfile(name) ? name : "generic");
  if (!isProfile(rawProfile)) return { ok: false, detail: `${pv}: expected ${ENDPOINT_PROFILES.join(" | ")}` };
  const tools = env[endpointToolsVar(name)] === "1";
  return { ok: true, value: { name, baseUrl: parsed.value.url, loopback: parsed.value.loopback, profile: rawProfile, ...(tools ? { tools: true as const } : {}) } };
}

/**
 * What a local server said about a model's tool calling, by endpoint URL and model id. Filled
 * by the daemon's detector (models/tool-support.ts) and read when a client is built, so a
 * client's capability stays fixed for its lifetime (spec S2: no runtime degradation). In
 * memory only: a restart asks again.
 */
const detectedTools = new Map<string, boolean>();
const detectedKey = (ep: Pick<EndpointConfig, "baseUrl">, model: string): string => `${ep.baseUrl}\u0000${model}`;

export function setDetectedToolSupport(ep: Pick<EndpointConfig, "baseUrl">, model: string, supported: boolean): void {
  detectedTools.set(detectedKey(ep, model), supported);
}

export function detectedToolSupport(ep: Pick<EndpointConfig, "baseUrl">, model: string): boolean | undefined {
  return detectedTools.get(detectedKey(ep, model));
}

/** Tests only: forget every detection. */
export function _resetDetectedToolSupport(): void {
  detectedTools.clear();
}

/** The user's explicit switch: "1" on, "0" off, anything else leaves it to the table and the server. */
export function toolsOverride(env: Record<string, string | undefined>): boolean | undefined {
  const v = env["AGENTIC_MODEL_TOOLS"];
  return v === "1" ? true : v === "0" ? false : undefined;
}

const loggedConfigErrors = new Set<string>();

/** Tests only: let the same config error log again. */
export function _resetConfigErrorLog(): void {
  loggedConfigErrors.clear();
}

/** The default model for a role (Anthropic). */
function defaultTarget(role: ModelRole): RoleTarget {
  return { ref: DEFAULT_ROLE_MODELS[role], secret: "ANTHROPIC_API_KEY", tools: true };
}

/**
 * What serves a role. An unset value gives the default. An invalid value (bad ref, missing
 * or unsafe base URL, unknown profile) logs a named error and yields a target with
 * `configError`: the role fails, it never falls back to another vendor. Never throws:
 * config is untrusted input.
 */
export function roleTarget(role: ModelRole, env: Record<string, string | undefined> = hostEnv()): RoleTarget {
  const raw = env[ENV_VAR[role]];
  if (raw === undefined || raw === "") return defaultTarget(role);
  const fail = (detail: string): RoleTarget => {
    const configError = `${ENV_VAR[role]} is invalid: ${detail}`;
    const line = `[models] ${configError}; the ${role} role is off until it is fixed`;
    // Several builders read the same role at startup: report each bad value once.
    const key = `${ENV_VAR[role]}\u0000${raw}\u0000${detail}`;
    if (!loggedConfigErrors.has(key)) {
      loggedConfigErrors.add(key);
      console.error(line);
    }
    return { ref: UNCONFIGURED_REF, secret: null, tools: false, configError };
  };
  const parsed = parseModelRef(raw);
  if (!parsed.ok) return fail(parsed.detail);
  const ref = parsed.value;
  const rule = VENDOR_RULES[ref.provider as SupportedProvider]; // parseModelRef accepts only supported vendors
  // A first-party vendor: its own Keychain account (or a sign-in), tools on.
  if (rule.endpoint === "none") {
    return "secret" in rule ? { ref, secret: rule.secret, tools: true } : { ref, secret: null, signIn: "chatgpt", tools: true };
  }
  if (ref.endpoint === undefined) return fail("missing @endpoint"); // parseModelRef already rejects this

  const ep = endpointConfig(ref.endpoint, env);
  if (!ep.ok) return fail(ep.detail);
  return {
    ref: { ...ref, ...(ep.value.loopback ? { local: true } : {}) },
    endpoint: ep.value,
    secret: ep.value.loopback ? null : compatSecretName(ref.endpoint),
    tools:
      toolsOverride(env) ??
      (ep.value.tools === true || OPENAI_COMPAT_TOOL_MODELS.has(ref.model) || detectedToolSupport(ep.value, ref.model) === true),
  };
}

/** Whether the role has its own value; unset means the role runs on its default. */
export function roleIsSet(role: ModelRole, env: Record<string, string | undefined> = hostEnv()): boolean {
  const raw = env[ENV_VAR[role]];
  return raw !== undefined && raw !== "";
}

/** The model for a role (see roleTarget). */
export function roleModelRef(role: ModelRole, env: Record<string, string | undefined>): ModelRef {
  return roleTarget(role, env).ref;
}
