import type { KeychainBackend, KeychainResult } from "../apps/daemon/domains/secrets/index.js";
import { isAcceptableKeyValue, securityAddLine, type SetResult } from "../apps/daemon/domains/secrets/keychain-line.js";

export interface FakeKeychain extends KeychainBackend {
  items(): ReadonlyMap<string, string>;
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
