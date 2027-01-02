import { createHash } from "node:crypto";
import { hostEnv } from "@agentic/kernel";
import type { ModelRef, ModelRole } from "./types.js";
import { COMPAT_ENDPOINT_NAME, compatSecretName, type ApiKeyName } from "../secrets/index.js";
import { CHAT_CONNECTIONS, chatConnection } from "./adapters/chat/index.js";

export const DEFAULT_ROLE_MODELS: Readonly<Record<Exclude<ModelRole, "memory">, ModelRef>> = {
  brain: { provider: "anthropic", model: "claude-sonnet-5-5" },
  fast: { provider: "anthropic", model: "claude-haiku-5-5" },
};

export const SUPPORTED_PROVIDERS: readonly string[] = CHAT_CONNECTIONS.map((c) => c.id);

export const OPENAI_COMPAT_TOOL_MODELS: ReadonlySet<string> = new Set<string>([
  "anthropic/claude-sonnet-5.6",
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-haiku-5.5",
  "openai/gpt-6.2-sol",
]);

export const ENDPOINT_PROFILES = ["ollama", "generic"] as const;
export type EndpointProfile = (typeof ENDPOINT_PROFILES)[number];

export interface EndpointConfig {
  name: string;
  baseUrl: string;
  loopback: boolean;
  profile: EndpointProfile;
  tools?: true;
}

export interface RoleTarget {
  ref: ModelRef;
  endpoint?: EndpointConfig;
  secret: ApiKeyName | null;
  signIn?: string;
  tools: boolean;
  configError?: string;
}

export const UNCONFIGURED_REF: ModelRef = { provider: "unconfigured", model: "unconfigured" };

const ENV_VAR: Readonly<Record<ModelRole, string>> = {
  brain: "AGENTIC_MODEL_BRAIN",
  fast: "AGENTIC_MODEL_FAST",
  memory: "AGENTIC_MODEL_MEMORY",
};

export const MODEL_CHOICE_UNREAD = "unread";
export const CHOOSE_MODEL_AGAIN = "I could not read which AI model you chose, so I sent nothing. Choose a model again in Settings.";

const VENDOR = /^[a-z0-9-]+$/;
const MODEL_ID = /^[A-Za-z0-9._/:-]+$/;

type Parsed<T> = { ok: true; value: T } | { ok: false; detail: string };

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
  const connection = chatConnection(provider);
  if (!connection) return { ok: false, detail: "unsupported provider" };
  const needsEndpoint = connection.access.kind === "endpoint";
  if (!needsEndpoint && endpoint !== undefined) return { ok: false, detail: `${provider} takes no @endpoint` };
  if (needsEndpoint && endpoint === undefined) {
    return { ok: false, detail: `${provider} needs @endpoint (e.g. openai-compat:qwen3:8b@ollama)` };
  }
  return { ok: true, value: endpoint === undefined ? { provider, model } : { provider, model, endpoint } };
}

export function endpointBaseUrlVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
}

export function endpointToolsVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_TOOLS`;
}

export function endpointProfileVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_PROFILE`;
}

export function endpointKeyOriginVar(name: string): string {
  return `AGENTIC_PROVIDER_${name.toUpperCase().replaceAll("-", "_")}_KEY_ORIGIN`;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]"]);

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

export function serverSecretName(name: string, baseUrl: string, boundTo: string | undefined): ApiKeyName {
  const { origin } = new URL(baseUrl);
  if (boundTo === origin) return compatSecretName(name);
  return compatSecretName(`${name}-${createHash("sha256").update(origin).digest("hex").slice(0, 16)}`);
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

const detectedTools = new Map<string, boolean>();
const detectedKey = (ep: Pick<EndpointConfig, "baseUrl">, model: string): string => `${ep.baseUrl}\u0000${model}`;

export function setDetectedToolSupport(ep: Pick<EndpointConfig, "baseUrl">, model: string, supported: boolean): void {
  detectedTools.set(detectedKey(ep, model), supported);
}

export function detectedToolSupport(ep: Pick<EndpointConfig, "baseUrl">, model: string): boolean | undefined {
  return detectedTools.get(detectedKey(ep, model));
}

export function _resetDetectedToolSupport(): void {
  detectedTools.clear();
}

export function toolsOverride(env: Record<string, string | undefined>): boolean | undefined {
  const v = env["AGENTIC_MODEL_TOOLS"];
  return v === "1" ? true : v === "0" ? false : undefined;
}

const loggedConfigErrors = new Set<string>();

export function _resetConfigErrorLog(): void {
  loggedConfigErrors.clear();
}

function defaultTarget(role: ModelRole, env: Record<string, string | undefined>): RoleTarget {
  if (role === "memory") return roleTarget("brain", env);
  const ref = DEFAULT_ROLE_MODELS[role];
  const access = chatConnection(ref.provider)?.access;
  return { ref, secret: access?.kind === "key" ? access.secret : null, tools: true };
}

export function roleTarget(role: ModelRole, env: Record<string, string | undefined> = hostEnv()): RoleTarget {
  const raw = env[ENV_VAR[role]];
  if (raw === undefined || raw === "") return defaultTarget(role, env);
  const fail = (detail: string): RoleTarget => {
    const configError = raw === MODEL_CHOICE_UNREAD ? detail : `${ENV_VAR[role]} is invalid: ${detail}`;
    const line = `[models] ${configError}; the ${role} role is off until it is fixed`;
    const key = `${ENV_VAR[role]}\u0000${raw}\u0000${detail}`;
    if (!loggedConfigErrors.has(key)) {
      loggedConfigErrors.add(key);
      console.error(line);
    }
    return { ref: UNCONFIGURED_REF, secret: null, tools: false, configError };
  };
  if (raw === MODEL_CHOICE_UNREAD) return fail(CHOOSE_MODEL_AGAIN);
  const parsed = parseModelRef(raw);
  if (!parsed.ok) return fail(parsed.detail);
  const ref = parsed.value;
  const access = chatConnection(ref.provider)?.access;
  if (access?.kind === "key") return { ref, secret: access.secret, tools: true };
  if (access?.kind === "sign-in") return { ref, secret: null, signIn: ref.provider, tools: true };
  if (ref.endpoint === undefined) return fail("missing @endpoint");

  const ep = endpointConfig(ref.endpoint, env);
  if (!ep.ok) return fail(ep.detail);
  return {
    ref: { ...ref, ...(ep.value.loopback ? { local: true } : {}) },
    endpoint: ep.value,
    secret: ep.value.loopback ? null : serverSecretName(ref.endpoint, ep.value.baseUrl, env[endpointKeyOriginVar(ref.endpoint)]),
    tools:
      toolsOverride(env) ??
      (ep.value.tools === true || OPENAI_COMPAT_TOOL_MODELS.has(ref.model) || detectedToolSupport(ep.value, ref.model) === true),
  };
}

export function roleIsSet(role: ModelRole, env: Record<string, string | undefined> = hostEnv()): boolean {
  const raw = env[ENV_VAR[role]];
  return raw !== undefined && raw !== "";
}
