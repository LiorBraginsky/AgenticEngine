/**
 * SecretStore (Phase 2 S2a): one Keychain account per provider key.
 *
 * Writers are the CLI scripts only (`keychain-set <provider>`); the daemon reads and
 * memoizes, so a replaced key reaches a running daemon only after it restarts.
 * A value never appears in argv, logs or error text: `security add-generic-password -w`
 * reads it from stdin (see scripts/keychain-set.ts for the stdin contract).
 */
import {
  KEYCHAIN_SERVICE,
  forgetResolved,
  isApiKeyName,
  resolveSecret,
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

export async function keychainSetMacOS(service: string, account: string, value: string): Promise<SetResult> {
  // -w as the LAST argument with no value: security reads the password and its
  // confirmation from stdin when stdin is not a TTY.
  const payload = new TextEncoder().encode(`${value}\n${value}\n`);
  try {
    const proc = Bun.spawn(["/usr/bin/security", "add-generic-password", "-U", "-s", service, "-a", account, "-w"], {
      // Same ReadableStream form keychain-set has used on macOS since the key chunk.
      stdin: new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code === 0) return { ok: true };
    const stderr = (await new Response(proc.stderr).text()).trim();
    return { ok: false, detail: `security exited ${code}${stderr ? `: ${stderr}` : ""}` };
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
  const writer = opts.keychainSet ?? keychainSetMacOS;
  const resolveOpts = { service, ...(opts.keychainGet ? { keychainGet: opts.keychainGet } : {}) };
  return {
    get: (name) => resolveSecret(name, resolveOpts),
    has: (name) => resolveSecret(name, resolveOpts).ok,
    async set(name, value) {
      const v = value.trim();
      if (!v) return { ok: false, detail: "empty value — nothing written" };
      const r = await writer(service, name, v);
      if (r.ok) forgetResolved(name, { service });
      return r;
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
  const m = /^compat:([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(arg);
  if (m) {
    const name = `COMPAT_${m[1]!.toUpperCase().replaceAll("-", "_")}_API_KEY`;
    if (isApiKeyName(name)) return { ok: true, name };
  }
  return { ok: false, detail: `unknown provider "${arg}"; use anthropic | openai | google | compat:<name>` };
}
