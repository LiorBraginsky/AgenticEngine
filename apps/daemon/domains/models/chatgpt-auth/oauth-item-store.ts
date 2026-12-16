/**
 * Keychain items read and written directly: no memo, no log, no `.env` fallback. For the
 * ChatGPT sign-in record, which rotates (the refresh token is replaced on every refresh) and is
 * written by more than one process (the sign-in CLI and the daemons' refresh).
 *
 * Writes go through the same `security -i` path as API keys (value on stdin, never argv) and
 * count only after a read-back returns exactly the value written.
 *
 * `security -i` reads each command as one line of at most ~4 KB, and the record (JWT access
 * token + refresh token) can be larger. So the record is a CHUNKED item: a header item
 * (`v1.<gen>.<bank>.<n>`) and n chunk items (`<gen>.<part>`) under `<account>_<bank><i>`.
 * A write fills the bank the header does not point at, then switches the header last: a crash
 * mid-write leaves the old record readable, and a chunk from another write (gen mismatch) is
 * never stitched in.
 */
import { randomBytes } from "node:crypto";
import { KEYCHAIN_SERVICE, keychainGetMacOS, testKeychain, type KeychainGetFn } from "../../secrets/cloud-secrets.js";
import { keychainSetMacOS, type KeychainSetFn, type SetResult } from "../../secrets/secret-store.js";

export const CHATGPT_OAUTH_ACCOUNT = "CHATGPT_OAUTH";
/** Stable per Mac; survives sign-out (sent as `ext_agent_host_id`). */
export const CHATGPT_HOST_ID_ACCOUNT = "CHATGPT_HOST_ID";

/** Chunk size: well under the ~4 KB `security -i` line with the command around it. */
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

/** One plain Keychain item (short values: the host id). */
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

/** Write refused because the current header could not be read (it may point at either bank). */
export const KEYCHAIN_NOT_READABLE = "Keychain record not readable; not overwriting it";

const HEADER = /^v1\.([0-9a-f]{16})\.([ab])\.(\d{1,2})$/;

/** A value of any length over a header item plus chunk items (see the file comment). */
export function chunkedKeychainItem(account: string, opts: KeychainItemOpts = {}): KeychainItem {
  const header = keychainItem(account, opts);
  const part = (bank: string, i: number) => keychainItem(`${account}_${bank}${i}`, opts);

  type Header = { ok: true; gen: string; bank: "a" | "b"; n: number } | { ok: false; reason: "missing" | "unreadable" };

  /** Damaged header contents read as "unreadable" too (the record is unusable either way). */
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
      // A header the Keychain refused to read may point at either bank: writing could overwrite
      // the live one in place, so refuse. Missing or damaged contents: start at bank a.
      // One read decides the bank: a second read could be refused and pass for damaged contents.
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
