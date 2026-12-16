/**
 * In-memory stand-in for the macOS Keychain: the backend every store uses under `bun test`
 * unless a test injects its own (installed by test-setup/test-isolation.ts).
 *
 * Items are kept per test file (the scope, by default `Bun.main`, which bun test sets to the
 * file it is running), so a value one file writes is never visible in another.
 * Writes are refused exactly where the real `security -i` writer refuses them.
 */
import type { KeychainBackend, KeychainResult } from "../apps/daemon/domains/secrets/cloud-secrets.js";
import { isAcceptableKeyValue, securityAddLine, type SetResult } from "../apps/daemon/domains/secrets/keychain-line.js";

export interface FakeKeychain extends KeychainBackend {
  /** The current scope's items, keyed `<service>\u0000<account>` (for assertions). */
  items(): ReadonlyMap<string, string>;
  /** Drop every scope's items. */
  clear(): void;
}

export function createFakeKeychain(scope: () => string = () => Bun.main): FakeKeychain {
  const scopes = new Map<string, Map<string, string>>();
  const current = (): Map<string, string> => {
    const key = scope();
    let items = scopes.get(key);
    if (!items) {
      items = new Map();
      scopes.set(key, items);
    }
    return items;
  };
  const itemKey = (service: string, account: string): string => `${service}\u0000${account}`;
  return {
    scope,
    get(service, account): KeychainResult {
      const value = current().get(itemKey(service, account));
      return value === undefined ? { ok: false, reason: "missing" } : { ok: true, value };
    },
    async set(service, account, value): Promise<SetResult> {
      if (!isAcceptableKeyValue(value)) return { ok: false, detail: "value has characters an API key never has" };
      if (securityAddLine(service, account, value) === null) return { ok: false, detail: "value too long for one security -i command line" };
      current().set(itemKey(service, account), value);
      return { ok: true };
    },
    async delete(service, account) {
      current().delete(itemKey(service, account));
    },
    items: () => current(),
    clear: () => scopes.clear(),
  };
}
