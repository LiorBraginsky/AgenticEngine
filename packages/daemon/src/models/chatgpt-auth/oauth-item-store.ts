/**
 * One Keychain item read and written directly: no memo, no log, no `.env` fallback.
 * For the ChatGPT sign-in record, which rotates (the refresh token is replaced on every
 * refresh) and is written by two processes (the sign-in CLI and the daemon's refresh).
 *
 * Writes go through the same `security -i` path as API keys (value on stdin, never argv) and
 * count only after a read-back returns exactly the value written.
 */
import { KEYCHAIN_SERVICE, keychainGetMacOS, type KeychainGetFn } from "../../secrets/cloud-secrets.js";
import { keychainSetMacOS, type KeychainSetFn, type SetResult } from "../../secrets/secret-store.js";

export const CHATGPT_OAUTH_ACCOUNT = "CHATGPT_OAUTH";
/** Stable per Mac; survives sign-out (sent as `ext_agent_host_id`). */
export const CHATGPT_HOST_ID_ACCOUNT = "CHATGPT_HOST_ID";

export type ItemRead = { ok: true; value: string } | { ok: false; reason: "missing" | "unreadable" };

export interface KeychainItem {
  read(): ItemRead;
  write(value: string): Promise<SetResult>;
}

export interface KeychainItemOpts {
  service?: string;
  keychainGet?: KeychainGetFn;
  keychainSet?: KeychainSetFn;
}

export function keychainItem(account: string, opts: KeychainItemOpts = {}): KeychainItem {
  const service = opts.service ?? KEYCHAIN_SERVICE;
  const get = opts.keychainGet ?? keychainGetMacOS;
  const set = opts.keychainSet ?? keychainSetMacOS;
  return {
    read() {
      const r = get(service, account);
      if (r.ok) return { ok: true, value: r.value };
      return { ok: false, reason: r.reason === "missing" ? "missing" : "unreadable" };
    },
    async write(value) {
      const w = await set(service, account, value);
      if (!w.ok) return w;
      const back = get(service, account);
      return back.ok && back.value === value ? { ok: true } : { ok: false, detail: "write not confirmed by read-back" };
    },
  };
}
