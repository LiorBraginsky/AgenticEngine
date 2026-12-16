/**
 * SecretStore (Phase 2 S2a): one Keychain account per provider key.
 *
 * Writers are the CLI scripts (`keychain-set <provider>`) and the settings screen's
 * POST /settings/key (spec S2 amendment 2026-12-09); the daemon reads and
 * memoizes, so a replaced key reaches a running daemon only after it restarts.
 * A value never appears in argv, logs or error text: it travels inside the command that
 * `security -i` reads from stdin (see keychainSetMacOS).
 */
import {
  KEYCHAIN_SERVICE,
  COMPAT_ENDPOINT_NAME,
  compatSecretName,
  forgetResolved,
  isApiKeyName,
  keychainGetMacOS,
  resolveSecret,
  testKeychain,
  type ApiKeyName,
  type KeychainGetFn,
  type ResolveResult,
} from "./cloud-secrets.js";

export type SetResult = { ok: true } | { ok: false; detail: string };

/** Writes one Keychain item; the value goes through stdin, never argv. */
export type KeychainSetFn = (service: string, account: string, value: string) => Promise<SetResult>;

export interface SecretStore {
  get(name: ApiKeyName): ResolveResult;
  set(name: ApiKeyName, value: string): Promise<SetResult>;
  has(name: ApiKeyName): boolean;
}

/**
 * Characters a provider key may hold. Keys are token-like (sk-ant-…, sk-proj-…, AIza…);
 * no whitespace, quotes or backslashes, so the value is one plain word for `security -i`.
 */
const KEY_VALUE = /^[A-Za-z0-9._~+/=:@-]+$/;

export function isAcceptableKeyValue(value: string): boolean {
  return KEY_VALUE.test(value);
}

/**
 * `security -i` reads each command with a fixed-size line buffer (4096 bytes in Apple's
 * security tool); a longer line would be cut and could store a truncated value. Refuse it.
 */
export const SECURITY_LINE_MAX = 4_000;
const SECURITY_TIMEOUT_MS = 10_000;

/** The `security -i` command line, or null when it is too long to send safely. */
export function securityAddLine(service: string, account: string, value: string): string | null {
  const line = `add-generic-password -U -s ${service} -a ${account} -w ${value}\n`;
  return Buffer.byteLength(line) > SECURITY_LINE_MAX ? null : line;
}

/**
 * Writes via `security -i`, which reads its COMMAND from stdin. `add-generic-password -w`
 * without a value is not usable: when a terminal is attached, security ignores stdin and
 * prompts on /dev/tty (seen on macOS in the PR #141 demo). With -i the value stays off
 * argv (ps) and no prompt runs. security -i may exit 0 when the inner command fails, so
 * the caller confirms the write by reading the item back.
 */
export async function keychainSetMacOS(service: string, account: string, value: string): Promise<SetResult> {
  if (!isAcceptableKeyValue(value)) return { ok: false, detail: "value has characters an API key never has" };
  const line = securityAddLine(service, account, value);
  if (line === null) return { ok: false, detail: "value too long for one security -i command line" };
  const payload = new TextEncoder().encode(line);
  try {
    const proc = Bun.spawn(["/usr/bin/security", "-i"], {
      stdin: new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
      stdout: "ignore",
      // Not echoed: an error line from security -i could quote the command, value included.
      stderr: "ignore",
      // A Keychain write must not hold the ChatGPT refresh lock indefinitely.
      timeout: SECURITY_TIMEOUT_MS,
    });
    const code = await proc.exited;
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
      // Read back: the write counts only if the Keychain now holds exactly this value.
      const back = reader(service, name);
      if (!back.ok || back.value !== v) return { ok: false, detail: "write not confirmed by read-back" };
      return { ok: true };
    },
  };
}

/**
 * Map the `keychain-set` CLI argument to a secret name.
 * (none) | anthropic | openai | google | compat:<name>   (name: lowercase letters, digits, '-')
 */
export function secretNameForProvider(arg: string | undefined): { ok: true; name: ApiKeyName } | { ok: false; detail: string } {
  if (arg === undefined || arg === "anthropic") return { ok: true, name: "ANTHROPIC_API_KEY" };
  if (arg === "openai") return { ok: true, name: "OPENAI_API_KEY" };
  if (arg === "google") return { ok: true, name: "GOOGLE_API_KEY" };
  if (arg.startsWith("compat:") && COMPAT_ENDPOINT_NAME.test(arg.slice("compat:".length))) {
    const name = compatSecretName(arg.slice("compat:".length));
    if (isApiKeyName(name)) return { ok: true, name };
  }
  return { ok: false, detail: `unknown provider "${arg}"; use anthropic | openai | google | compat:<name>` };
}
