import { keychainInteractive } from "@agentic/kernel";
import {
  KEYCHAIN_SERVICE,
  COMPAT_ENDPOINT_NAME,
  compatSecretName,
  forgetResolved,
  isApiKeyName,
  keychainGetMacOS,
  modelSecretName,
  resolveSecret,
  speechSecretName,
  testKeychain,
  type ApiKeyName,
  type KeychainGetFn,
  type ResolveResult,
} from "./cloud-secrets.js";
import { isAcceptableKeyValue, securityAddLine, type SetResult } from "./keychain-line.js";

export { isAcceptableKeyValue, SECURITY_LINE_MAX, securityAddLine, type SetResult } from "./keychain-line.js";

export type KeychainSetFn = (service: string, account: string, value: string) => Promise<SetResult>;

export interface SecretStore {
  get(name: ApiKeyName): ResolveResult;
  set(name: ApiKeyName, value: string): Promise<SetResult>;
  has(name: ApiKeyName): boolean;
}

const SECURITY_TIMEOUT_MS = 10_000;

export async function keychainSetMacOS(service: string, account: string, value: string): Promise<SetResult> {
  if (!isAcceptableKeyValue(value)) return { ok: false, detail: "value has characters an API key never has" };
  const line = securityAddLine(service, account, value);
  if (line === null) return { ok: false, detail: "value too long for one security -i command line" };
  const payload = new TextEncoder().encode(line);
  try {
    const code = await keychainInteractive(payload, SECURITY_TIMEOUT_MS);
    return code === 0 ? { ok: true } : { ok: false, detail: `security exited ${code}` };
  } catch (err: unknown) {
    return { ok: false, detail: `/usr/bin/security spawn failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export interface SecretStoreOpts {
  keychainGet?: KeychainGetFn;
  keychainSet?: KeychainSetFn;
  service?: string;
}

export function createSecretStore(opts: SecretStoreOpts = {}): SecretStore {
  const service = opts.service ?? KEYCHAIN_SERVICE;
  const writer = opts.keychainSet ?? testKeychain()?.set ?? keychainSetMacOS;
  const reader = opts.keychainGet ?? testKeychain()?.get ?? keychainGetMacOS;
  const resolveOpts = { service, ...(opts.keychainGet ? { keychainGet: opts.keychainGet } : {}) };
  return {
    get: (name) => resolveSecret(name, resolveOpts),
    has: (name) => resolveSecret(name, resolveOpts).ok,
    async set(name, value) {
      const v = value.trim();
      if (!v) return { ok: false, detail: "empty value — nothing written" };
      if (!isAcceptableKeyValue(v)) return { ok: false, detail: "value has characters an API key never has" };
      const r = await writer(service, name, v);
      if (!r.ok) return r;
      forgetResolved(name, { service });
      const back = reader(service, name);
      if (!back.ok || back.value !== v) return { ok: false, detail: "write not confirmed by read-back" };
      return { ok: true };
    },
  };
}

export function secretNameForProvider(arg: string | undefined): { ok: true; name: ApiKeyName } | { ok: false; detail: string } {
  if (arg === undefined || arg === "anthropic") return { ok: true, name: "ANTHROPIC_API_KEY" };
  if (arg === "openai") return { ok: true, name: "OPENAI_API_KEY" };
  if (arg === "google") return { ok: true, name: "GOOGLE_API_KEY" };
  for (const [kind, nameOf] of [["compat:", compatSecretName], ["speech:", speechSecretName], ["model:", modelSecretName]] as const) {
    if (!arg.startsWith(kind) || !COMPAT_ENDPOINT_NAME.test(arg.slice(kind.length))) continue;
    const name = nameOf(arg.slice(kind.length));
    if (isApiKeyName(name)) return { ok: true, name };
  }
  return { ok: false, detail: `unknown provider "${arg}"; use anthropic | openai | google | compat:<name> | speech:<service> | model:<connection>` };
}
