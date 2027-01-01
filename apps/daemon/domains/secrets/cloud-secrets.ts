import { hostEnv, keychainFind, registerSecret, type KeychainFindProcess } from "@agentic/kernel";
import type { KeychainSetFn } from "./secret-store.js";
import { testKeychain } from "./test-keychain.js";

export const KEYCHAIN_SERVICE = "agentic-engine";

const FIX_COMMAND = "bun run --cwd apps/daemon keychain-set";

export type ApiKeyName =
  | "ANTHROPIC_API_KEY"
  | "OPENAI_API_KEY"
  | "GOOGLE_API_KEY"
  | `COMPAT_${string}_API_KEY`
  | `SPEECH_${string}_API_KEY`
  | `MODEL_${string}_API_KEY`;

const API_KEY_NAME = /^(?:(?:ANTHROPIC|OPENAI|GOOGLE)_API_KEY|(?:COMPAT|SPEECH|MODEL)_[A-Z0-9]+(?:_[A-Z0-9]+)*_API_KEY)$/;

export const COMPAT_ENDPOINT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function compatSecretName(endpoint: string): ApiKeyName {
  return `COMPAT_${endpoint.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

export function speechSecretName(service: string): ApiKeyName {
  return `SPEECH_${service.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

export function modelSecretName(connection: string): ApiKeyName {
  return `MODEL_${connection.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

export function providerForSecretName(name: ApiKeyName): string {
  return name.slice(0, -"_API_KEY".length).toLowerCase().replaceAll("_", "-").replace(/^(compat|speech|model)-/, "$1:");
}

export function isApiKeyName(name: string): name is ApiKeyName {
  return API_KEY_NAME.test(name);
}

function fixCommandFor(name: ApiKeyName): string {
  return name === "ANTHROPIC_API_KEY" ? FIX_COMMAND : `${FIX_COMMAND} ${providerForSecretName(name)}`;
}

export type KeychainSuccess = { ok: true; value: string };
export type KeychainFailure = {
  ok: false;
  reason: "cli_not_found" | "missing" | "acl_denied";
};
export type KeychainResult = KeychainSuccess | KeychainFailure;

export type KeychainGetFn = (service: string, account: string) => KeychainResult;

export type ResolveSuccess = { ok: true; key: string; source: "keychain" | "dotenv" };
export type ResolveFailure = {
  ok: false;
  reason: "missing" | "acl_denied" | "cli_not_found";
  triedStores: string[];
  fixHint: string;
};
export type ResolveResult = ResolveSuccess | ResolveFailure;

export interface ResolveOpts {
  keychainGet?: KeychainGetFn;
  service?: string;
  account?: string;
}

export function _classifyKeychainStderr(
  lowercasedStderr: string,
  exitCode: number | null,
): "missing" | "acl_denied" | "cli_not_found" {
  if (
    lowercasedStderr.includes("could not be found") ||
    lowercasedStderr.includes("errsecitemnotfound")
  ) {
    return "missing";
  }

  if (
    lowercasedStderr.includes("user interaction not allowed") ||
    lowercasedStderr.includes("acl") ||
    lowercasedStderr.includes("denied") ||
    lowercasedStderr.includes("authorizationdenied") ||
    lowercasedStderr.includes("errsecinteractionnotallowed")
  ) {
    return "acl_denied";
  }

  if (exitCode === null) {
    return "cli_not_found";
  }

  return "acl_denied";
}

export function keychainGetMacOS(service: string, account: string): KeychainResult {
  let proc: KeychainFindProcess;
  try {
    proc = keychainFind(service, account);
  } catch (err: unknown) {
    console.error(
      "[cloud-secrets] /usr/bin/security spawn failed:",
      err instanceof Error ? err.message : String(err),
    );
    return { ok: false, reason: "cli_not_found" };
  }

  if (proc.exitCode === 0) {
    const raw = new TextDecoder().decode(proc.stdout).trim();
    if (raw.length > 0) {
      return { ok: true, value: raw };
    }
    return { ok: false, reason: "missing" };
  }

  const stderr = new TextDecoder().decode(proc.stderr).trim().toLowerCase();
  const reason = _classifyKeychainStderr(stderr, proc.exitCode);
  return { ok: false, reason };
}

export interface KeychainBackend {
  get: KeychainGetFn;
  set: KeychainSetFn;
  delete(service: string, account: string): Promise<void>;
  scope(): string;
}

export { _installTestKeychain, testKeychain } from "./test-keychain.js";

function buildTriedStores(): string[] {
  const stores = [`macOS Keychain service '${KEYCHAIN_SERVICE}'`];
  if (hostEnv().AGENTIC_ENV !== "dev") {
    stores.push(".env fallback disabled (AGENTIC_ENV≠dev)");
  }
  return stores;
}

function buildFixHint(name: ApiKeyName, reason: "missing" | "acl_denied" | "cli_not_found"): string {
  const storesStr = buildTriedStores().join("; ");
  const fix = fixCommandFor(name);
  switch (reason) {
    case "missing":
      return `${name} not found in Keychain (tried: ${storesStr}). Fix: ${fix}`;
    case "acl_denied":
      return (
        `${name} Keychain read was denied (ACL prompt / access denied) ` +
        `(tried: ${storesStr}). Fix: re-add the key via ${fix} or grant CLI access in Keychain Access.app`
      );
    case "cli_not_found":
      return (
        `${name} could not be read — /usr/bin/security not found or failed to spawn ` +
        `(tried: ${storesStr}). Fix: verify macOS installation or ${fix}`
      );
  }
}

const _memo = new Map<string, ResolveSuccess>();
const _loggedFailure = new Map<string, string>();

function memoKey(name: ApiKeyName, opts: Pick<ResolveOpts, "service" | "account">): string {
  const testBackend = testKeychain();
  const scope = testBackend ? `${testBackend.scope()}\u0000` : "";
  return `${scope}${opts.service ?? KEYCHAIN_SERVICE}\u0000${opts.account ?? name}`;
}

export function _resetMemo(): void {
  _memo.clear();
  _loggedFailure.clear();
}

export function forgetResolved(name: ApiKeyName, opts: Pick<ResolveOpts, "service" | "account"> = {}): void {
  _memo.delete(memoKey(name, opts));
  _loggedFailure.delete(memoKey(name, opts));
}

export function resolveSecret(name: ApiKeyName, opts: ResolveOpts = {}): ResolveResult {
  const key = memoKey(name, opts);
  const memo = _memo.get(key);
  if (memo) return memo;

  const get: KeychainGetFn = opts.keychainGet ?? testKeychain()?.get ?? keychainGetMacOS;
  const service = opts.service ?? KEYCHAIN_SERVICE;
  const account = opts.account ?? name;
  const keychainResult = get(service, account);

  if (keychainResult.ok) {
    const success: ResolveSuccess = { ok: true, key: keychainResult.value, source: "keychain" };
    registerSecret(success.key);
    _memo.set(key, success);
    _loggedFailure.delete(key);
    console.log(`[cloud-secrets] resolved ${name} source=keychain`);
    return success;
  }

  if (hostEnv().AGENTIC_ENV === "dev") {
    const envKey = hostEnv()[name];
    if (envKey && envKey.trim().length > 0) {
      const success: ResolveSuccess = { ok: true, key: envKey, source: "dotenv" };
      registerSecret(success.key);
      _memo.set(key, success);
      console.log(`[cloud-secrets] resolved ${name} source=dotenv (dev)`);
      return success;
    }
  }

  const reason = keychainResult.reason;
  const triedStores = buildTriedStores();
  const fixHint = buildFixHint(name, reason);
  if (_loggedFailure.get(key) !== reason) {
    _loggedFailure.set(key, reason);
    console.error(`[cloud-secrets] ${name} resolution failed reason=${reason} (logged once until it changes)`);
  }

  return { ok: false, reason, triedStores, fixHint };
}

export function keyInEnv(name: ApiKeyName): boolean {
  const r = resolveSecret(name);
  return r.ok && r.source === "dotenv";
}

export function resolveAnthropicKey(opts: ResolveOpts = {}): ResolveResult {
  return resolveSecret("ANTHROPIC_API_KEY", opts);
}
