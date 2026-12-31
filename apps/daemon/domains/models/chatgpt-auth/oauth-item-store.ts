import { randomBytes } from "node:crypto";
import { KEYCHAIN_SERVICE, keychainGetMacOS, keychainSetMacOS, testKeychain, type KeychainGetFn, type KeychainSetFn, type SetResult } from "../../secrets/index.js";

export const CHATGPT_OAUTH_ACCOUNT = "CHATGPT_OAUTH";
export const CHATGPT_HOST_ID_ACCOUNT = "CHATGPT_HOST_ID";

export const CHUNK_CHARS = 3_000;
const MAX_CHUNKS = 16;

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
  const get = opts.keychainGet ?? testKeychain()?.get ?? keychainGetMacOS;
  const set = opts.keychainSet ?? testKeychain()?.set ?? keychainSetMacOS;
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

export const KEYCHAIN_NOT_READABLE = "Keychain record not readable; not overwriting it";

const HEADER = /^v1\.([0-9a-f]{16})\.([ab])\.(\d{1,2})$/;

export function chunkedKeychainItem(account: string, opts: KeychainItemOpts = {}): KeychainItem {
  const header = keychainItem(account, opts);
  const part = (bank: string, i: number) => keychainItem(`${account}_${bank}${i}`, opts);

  type Header = { ok: true; gen: string; bank: "a" | "b"; n: number } | { ok: false; reason: "missing" | "unreadable" };

  function parseHeader(value: string): Header {
    const m = HEADER.exec(value);
    const n = m ? Number(m[3]) : 0;
    if (!m || n < 1 || n > MAX_CHUNKS) return { ok: false, reason: "unreadable" };
    return { ok: true, gen: m[1]!, bank: m[2] as "a" | "b", n };
  }

  function readHeader(): Header {
    const h = header.read();
    return h.ok ? parseHeader(h.value) : h;
  }

  return {
    read() {
      const h = readHeader();
      if (!h.ok) return h;
      let value = "";
      for (let i = 0; i < h.n; i++) {
        const c = part(h.bank, i).read();
        if (!c.ok || !c.value.startsWith(`${h.gen}.`)) return { ok: false, reason: "unreadable" };
        value += c.value.slice(h.gen.length + 1);
      }
      return { ok: true, value };
    },
    async write(value) {
      const n = Math.max(1, Math.ceil(value.length / CHUNK_CHARS));
      if (n > MAX_CHUNKS) return { ok: false, detail: "value too large for the Keychain record" };
      const raw = header.read();
      if (!raw.ok && raw.reason === "unreadable") {
        return { ok: false, detail: KEYCHAIN_NOT_READABLE };
      }
      const current: Header = raw.ok ? parseHeader(raw.value) : raw;
      const bank = current.ok && current.bank === "a" ? "b" : "a";
      const gen = randomBytes(8).toString("hex");
      for (let i = 0; i < n; i++) {
        const w = await part(bank, i).write(`${gen}.${value.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS)}`);
        if (!w.ok) return w;
      }
      return header.write(`v1.${gen}.${bank}.${n}`);
    },
  };
}

export const subscriptionSignedIn = (): boolean => keychainItem(CHATGPT_OAUTH_ACCOUNT).read().ok;
