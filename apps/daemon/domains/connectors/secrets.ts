/**
 * Connector secrets in the macOS Keychain (Phase 3a spec D1).
 *
 * Accounts (service "agentic-engine"):
 *   connector.<id>.env.<NAME>     one stdio env value
 *   connector.<id>.header.<NAME>  one http header value
 *   connector.<id>.oauth          OAuth tokens + client information (JSON)
 *
 * Values are stored base64-encoded so ANY value (spaces, quotes, JSON) is one plain word for
 * `security -i`, which reads the whole command, value included, from stdin (never argv).
 * Reuses the S2a writer/reader; deletion passes only the service and account on argv.
 */
import { KEYCHAIN_SERVICE, keychainGetMacOS, testKeychain, type KeychainGetFn } from "../secrets/cloud-secrets.js";
import { keychainSetMacOS, type KeychainSetFn } from "../secrets/secret-store.js";

export interface ConnectorSecrets {
  get(account: string): string | undefined;
  set(account: string, value: string): Promise<boolean>;
  delete(account: string): Promise<void>;
}

export type KeychainDeleteFn = (service: string, account: string) => Promise<void>;

export async function keychainDeleteMacOS(service: string, account: string): Promise<void> {
  try {
    const proc = Bun.spawn(["/usr/bin/security", "delete-generic-password", "-s", service, "-a", account], {
      stdout: "ignore",
      stderr: "ignore",
    });
    await proc.exited; // non-zero = not found: fine
  } catch (err: unknown) {
    console.error("[connectors] keychain delete failed:", err instanceof Error ? err.message : String(err));
  }
}

const ACCOUNT_RE = /^connector\.[a-z0-9-]{1,24}\.(?:oauth|env\.[A-Za-z_][A-Za-z0-9_]{0,127}|header\.[A-Za-z0-9-]{1,128})$/;

export function isConnectorAccount(account: string): boolean {
  return ACCOUNT_RE.test(account);
}

export const envAccount = (id: string, name: string): string => `connector.${id}.env.${name}`;
export const headerAccount = (id: string, name: string): string => `connector.${id}.header.${name}`;
export const oauthAccount = (id: string): string => `connector.${id}.oauth`;

export interface KeychainConnectorSecretsOpts {
  service?: string;
  keychainGet?: KeychainGetFn;
  keychainSet?: KeychainSetFn;
  keychainDelete?: KeychainDeleteFn;
}

/** Production implementation over /usr/bin/security (the in-memory fake under bun test); the three backends are injectable. */
export function createKeychainConnectorSecrets(opts: KeychainConnectorSecretsOpts = {}): ConnectorSecrets {
  const service = opts.service ?? KEYCHAIN_SERVICE;
  const fake = testKeychain();
  const get = opts.keychainGet ?? fake?.get ?? keychainGetMacOS;
  const set = opts.keychainSet ?? fake?.set ?? keychainSetMacOS;
  const del = opts.keychainDelete ?? fake?.delete ?? keychainDeleteMacOS;
  // Decoded values for the process lifetime; `null` caches a miss so a missing account does not
  // re-spawn /usr/bin/security (synchronously) on every request. set()/delete() clear the entry.
  const cache = new Map<string, string | null>();
  return {
    get(account) {
      if (!isConnectorAccount(account)) return undefined;
      const hit = cache.get(account);
      if (hit !== undefined) return hit ?? undefined;
      const r = get(service, account);
      const value = r.ok ? Buffer.from(r.value, "base64").toString("utf8") : null;
      cache.set(account, value);
      return value ?? undefined;
    },
    async set(account, value) {
      if (!isConnectorAccount(account)) return false;
      const encoded = Buffer.from(value, "utf8").toString("base64");
      const w = await set(service, account, encoded);
      cache.delete(account);
      if (!w.ok) return false;
      const back = get(service, account); // confirm by read-back (security -i may exit 0 on failure)
      if (!back.ok || back.value !== encoded) return false;
      cache.set(account, value);
      return true;
    },
    async delete(account) {
      cache.delete(account);
      if (!isConnectorAccount(account)) return;
      await del(service, account);
    },
  };
}

/** In-memory secrets for tests and harnesses. Never used in production. */
export function createMemoryConnectorSecrets(initial: Record<string, string> = {}): ConnectorSecrets & { dump(): Map<string, string> } {
  const m = new Map(Object.entries(initial));
  return {
    get: (a) => m.get(a),
    set: async (a, v) => {
      if (!isConnectorAccount(a)) return false;
      m.set(a, v);
      return true;
    },
    delete: async (a) => {
      m.delete(a);
    },
    dump: () => m,
  };
}
