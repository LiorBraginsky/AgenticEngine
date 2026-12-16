/**
 * cloud-secrets — resolve provider API keys from macOS Keychain (prod) or
 * Bun.env/.env fallback (dev only).
 *
 * ─── Service / account ────────────────────────────────────────────────────
 *   service  : "agentic-engine"
 *   account  : the secret name, one per provider (Phase 2 S2a):
 *              ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY, COMPAT_<NAME>_API_KEY
 *
 * These names MUST match the setup script (packages/daemon/scripts/keychain-set.ts)
 * and the behavioral probe (keychain-prod-probe.ts). A mismatch is the #1 cause
 * of false "missing" / "acl_denied" reports.
 *
 * ─── Dev vs prod gate (C1) ────────────────────────────────────────────────
 * .env / Bun.env fallback is permitted ONLY when `Bun.env.AGENTIC_ENV === "dev"`.
 * Absent → denied → prod-safe default. An env-isolated (env -i) daemon receives
 * no AGENTIC_ENV and cannot fall back even if a .env were reachable.
 *
 * ─── Failure modes ────────────────────────────────────────────────────────
 *   cli_not_found — spawn failure / ENOENT (/usr/bin/security not found).
 *   missing       — non-zero exit with item-not-found stderr.
 *   acl_denied    — non-zero exit consistent with an ACL prompt/denial.
 *
 * ─── NEVER log the key value (spec §3.8) ─────────────────────────────────
 *
 * ─── Memoization (B1) ─────────────────────────────────────────────────────
 * Successful resolution is cached per secret name for the process lifetime — one
 * shell-out per name per process. Failures are NOT memoized so transient ACL
 * conditions can recover. SecretStore.set() clears that name's memo.
 */

import { registerSecret } from "../log-guard.js";
import type { KeychainSetFn } from "./secret-store.js";

// ── Constants ─────────────────────────────────────────────────────────────

export const KEYCHAIN_SERVICE = "agentic-engine";
export const KEYCHAIN_ACCOUNT = "ANTHROPIC_API_KEY";

const FIX_COMMAND = "bun run --cwd packages/daemon keychain-set";

/** API-key secret names. One Keychain account each, under KEYCHAIN_SERVICE. */
export type ApiKeyName =
  | "ANTHROPIC_API_KEY"
  | "OPENAI_API_KEY"
  | "GOOGLE_API_KEY"
  | `COMPAT_${string}_API_KEY`;

const API_KEY_NAME = /^(?:(?:ANTHROPIC|OPENAI|GOOGLE)_API_KEY|COMPAT_[A-Z0-9]+(?:_[A-Z0-9]+)*_API_KEY)$/;

/** A named OpenAI-compatible endpoint: lowercase letters and digits, '-' between them. */
export const COMPAT_ENDPOINT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `deep-seek` → `COMPAT_DEEP_SEEK_API_KEY`: the one mapping config and keychain-set share. */
export function compatSecretName(endpoint: string): ApiKeyName {
  return `COMPAT_${endpoint.toUpperCase().replaceAll("-", "_")}_API_KEY`;
}

export function isApiKeyName(name: string): name is ApiKeyName {
  return API_KEY_NAME.test(name);
}

/** The `keychain-set` argument that writes this secret (empty for the default, Anthropic). */
function fixCommandFor(name: ApiKeyName): string {
  if (name === "ANTHROPIC_API_KEY") return FIX_COMMAND;
  if (name === "OPENAI_API_KEY") return `${FIX_COMMAND} openai`;
  if (name === "GOOGLE_API_KEY") return `${FIX_COMMAND} google`;
  const compat = name.slice("COMPAT_".length, -"_API_KEY".length).toLowerCase().replaceAll("_", "-");
  return `${FIX_COMMAND} compat:${compat}`;
}

// ── Types ──────────────────────────────────────────────────────────────────

export type KeychainSuccess = { ok: true; value: string };
export type KeychainFailure = {
  ok: false;
  reason: "cli_not_found" | "missing" | "acl_denied";
};
export type KeychainResult = KeychainSuccess | KeychainFailure;

/**
 * Injectable Keychain getter — allows unit tests to inject a fake without
 * shelling out. Production uses the real `keychainGet` backed by /usr/bin/security.
 */
export type KeychainGetFn = (service: string, account: string) => KeychainResult;

export type ResolveSuccess = { ok: true; key: string; source: "keychain" | "dotenv" };
export type ResolveFailure = {
  ok: false;
  reason: "missing" | "acl_denied" | "cli_not_found";
  triedStores: string[];
  fixHint: string;
};
export type ResolveResult = ResolveSuccess | ResolveFailure;

/** Options for resolveSecret — allows test injection. */
export interface ResolveOpts {
  /** Override the Keychain backend (for unit tests). Defaults to the real implementation. */
  keychainGet?: KeychainGetFn;
  /**
   * Override the Keychain service name looked up by the production keychainGetMacOS
   * implementation. Used ONLY by the real-I/O integration test to target the
   * "agentic-engine-test" namespace without touching the production item.
   * Never set in production code — defaults to KEYCHAIN_SERVICE.
   */
  service?: string;
  /**
   * Override the Keychain account name looked up by the production keychainGetMacOS
   * implementation. Used ONLY by the real-I/O integration test to target a
   * random-UUID test account. Never set in production code — defaults to the secret name.
   */
  account?: string;
}

// ── macOS Keychain helper (absolute path — Grill #1) ─────────────────────

/**
 * Classifies a non-zero-exit stderr from /usr/bin/security find-generic-password
 * into a named failure reason.
 *
 * Exported for unit testing — the classification logic is load-bearing (an ACL denial
 * MUST NOT be misreported as `missing`). Accepts already-lowercased stderr.
 *
 * Rules:
 *   - "could not be found" / "errsecitemnotfound" → missing (item absent).
 *   - ACL / denial patterns → acl_denied (known-risk signal).
 *   - All match literals are lowercase — caller must pass lowercased input.
 *   - Do NOT add bare digit strings (e.g. "44") — they match too broadly and can
 *     misclassify an ACL denial whose stderr contains those digits.
 */
export function _classifyKeychainStderr(
  lowercasedStderr: string,
  exitCode: number | null,
): "missing" | "acl_denied" | "cli_not_found" {
  // Item-not-found patterns
  if (
    lowercasedStderr.includes("could not be found") ||
    lowercasedStderr.includes("errsecitemnotfound")
  ) {
    return "missing";
  }

  // ACL / user-interaction prompt denial patterns.
  // All literals MUST be lowercase to match the .toLowerCase() applied by the caller.
  if (
    lowercasedStderr.includes("user interaction not allowed") ||
    lowercasedStderr.includes("acl") ||
    lowercasedStderr.includes("denied") ||
    lowercasedStderr.includes("authorizationdenied") ||
    lowercasedStderr.includes("errsecinteractionnotallowed")
  ) {
    return "acl_denied";
  }

  // No exit code (process killed) → treat as cli issue
  if (exitCode === null) {
    return "cli_not_found";
  }

  // Default: unrecognised non-zero stderr → acl_denied (safer over-report)
  return "acl_denied";
}

/**
 * Reads a password from the macOS Keychain via /usr/bin/security.
 *
 * Uses the absolute path /usr/bin/security because env -i strips PATH, and a
 * bare "security" would ENOENT — masquerading as an ACL denial (Grill #1).
 *
 * This is the macOS-specific backend. A future non-macOS backend slots here
 * beside it without touching the resolver's contract.
 */
export function keychainGetMacOS(service: string, account: string): KeychainResult {
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync(
      ["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w"],
      { stderr: "pipe" },
    );
  } catch (err: unknown) {
    // Spawn itself failed (e.g. ENOENT — /usr/bin/security not present)
    console.error(
      "[cloud-secrets] /usr/bin/security spawn failed:",
      err instanceof Error ? err.message : String(err),
    );
    return { ok: false, reason: "cli_not_found" };
  }

  if (proc.exitCode === 0) {
    // stdout is the password with a trailing newline
    const raw = new TextDecoder().decode(proc.stdout).trim();
    if (raw.length > 0) {
      return { ok: true, value: raw };
    }
    // Unlikely: exit 0 but empty — treat as missing
    return { ok: false, reason: "missing" };
  }

  // Non-zero exit — classify via the exported classifier
  const stderr = new TextDecoder().decode(proc.stderr).trim().toLowerCase();
  const reason = _classifyKeychainStderr(stderr, proc.exitCode);
  return { ok: false, reason };
}

// ── The one "running under bun test" switch ──────────────────────────────

/** The Keychain operations every store is built from (production: /usr/bin/security). */
export interface KeychainBackend {
  get: KeychainGetFn;
  set: KeychainSetFn;
  delete(service: string, account: string): Promise<void>;
  /** Namespace for resolveSecret's memo, so a memoized value never outlives its backend's scope. */
  scope(): string;
}

let testBackend: KeychainBackend | undefined;

/**
 * Called once, by the bun test preload (test-setup/test-isolation.ts) and by nothing else. From then
 * on every store that is not handed its own backend uses this in-memory one instead of the Keychain.
 * Outside `bun test` nothing calls it, so the packaged app and `bun run dev` keep the macOS backend.
 */
export function _installTestKeychain(backend: KeychainBackend): void {
  if (testBackend) throw new Error("a test Keychain backend is already installed");
  testBackend = backend;
}

/** The backend the test preload installed; undefined outside `bun test`. Defaults read only this. */
export function testKeychain(): KeychainBackend | undefined {
  return testBackend;
}

// ── Failure message builders ───────────────────────────────────────────────

function buildTriedStores(): string[] {
  const stores = [`macOS Keychain service '${KEYCHAIN_SERVICE}'`];
  if (Bun.env.AGENTIC_ENV !== "dev") {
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

// ── Memoization ───────────────────────────────────────────────────────────

/** Keyed by Keychain service + account, so a test namespace never serves (or poisons) production. */
const _memo = new Map<string, ResolveSuccess>();
/** The failure reason last logged per item: the settings screen polls key status, so one missing
 *  key logged on every poll buried the daemon log (60 lines on Lior's Mac, 2026-12-10). */
const _loggedFailure = new Map<string, string>();

function memoKey(name: ApiKeyName, opts: Pick<ResolveOpts, "service" | "account">): string {
  const scope = testBackend ? `${testBackend.scope()}\u0000` : "";
  return `${scope}${opts.service ?? KEYCHAIN_SERVICE}\u0000${opts.account ?? name}`;
}

/**
 * Reset the memo — for unit tests only (exported as _resetMemo).
 * Never call this in production code.
 */
export function _resetMemo(): void {
  _memo.clear();
  _loggedFailure.clear();
}

/**
 * Drop one item's memo in THIS process (SecretStore.set after a successful write).
 * A running daemon keeps its own memo: a replaced key takes effect after a daemon restart.
 */
export function forgetResolved(name: ApiKeyName, opts: Pick<ResolveOpts, "service" | "account"> = {}): void {
  _memo.delete(memoKey(name, opts));
  _loggedFailure.delete(memoKey(name, opts));
}

// ── Public resolver ───────────────────────────────────────────────────────

/**
 * Resolve one provider API key.
 *
 * Resolution order:
 *   1. macOS Keychain (service="agentic-engine", account=<name>)
 *   2. Bun.env[<name>] — ONLY if AGENTIC_ENV === "dev" (C1 gate)
 *
 * Returns a result object — never throws, never logs the key value.
 * Successful results are memoized per Keychain service + account for the process
 * lifetime; failures are not (transient ACL recovery).
 */
export function resolveSecret(name: ApiKeyName, opts: ResolveOpts = {}): ResolveResult {
  const key = memoKey(name, opts);
  const memo = _memo.get(key);
  if (memo) return memo;

  const get: KeychainGetFn = opts.keychainGet ?? testBackend?.get ?? keychainGetMacOS;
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

  // Keychain failed — try .env fallback if dev gate permits
  if (Bun.env.AGENTIC_ENV === "dev") {
    const envKey = Bun.env[name];
    if (envKey && envKey.trim().length > 0) {
      const success: ResolveSuccess = { ok: true, key: envKey, source: "dotenv" };
      registerSecret(success.key);
      _memo.set(key, success);
      console.log(`[cloud-secrets] resolved ${name} source=dotenv (dev)`);
      return success;
    }
  }

  // Both stores failed — build a loud, named failure
  const reason = keychainResult.reason;
  const triedStores = buildTriedStores();
  const fixHint = buildFixHint(name, reason);
  if (_loggedFailure.get(key) !== reason) {
    _loggedFailure.set(key, reason);
    console.error(`[cloud-secrets] ${name} resolution failed reason=${reason} (logged once until it changes)`);
  }

  return { ok: false, reason, triedStores, fixHint };
}

/** The Anthropic key (account ANTHROPIC_API_KEY — existing Keychain items keep working). */
export function resolveAnthropicKey(opts: ResolveOpts = {}): ResolveResult {
  return resolveSecret("ANTHROPIC_API_KEY", opts);
}
