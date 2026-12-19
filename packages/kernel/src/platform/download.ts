/**
 * The door to large downloads (model weights): one URL streamed to `<dest>.part`, counted and
 * hashed as it arrives, then renamed over `dest` only when the size and SHA-256 match what the
 * caller pinned. A crash, a cut connection or a wrong file never leaves anything at `dest`.
 * Redirects are followed (model hosts send files from a CDN); the caller picks the first URL.
 */
import { closeSync, openSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import type { FetchFn } from "../http/read-capped.js";

export interface DownloadOptions {
  /** The file's exact size; more bytes stop the download at once. */
  bytes: number;
  /** Lowercase hex SHA-256 of the whole file. */
  sha256: string;
  /** Called as bytes arrive (at most every `progressEveryBytes`, and at the end). */
  onProgress?: (done: number, total: number) => void;
  progressEveryBytes?: number;
  signal?: AbortSignal;
  fetchFn?: FetchFn;
  /** File mode of the result; default 0o644. */
  mode?: number;
}

/** Why a download failed, without the URL's query or any header. */
export class DownloadError extends Error {
  constructor(readonly reason: "http" | "size" | "sha256" | "aborted" | "io", detail: string) {
    super(detail);
  }
}

export async function downloadToFile(url: string, dest: string, opts: DownloadOptions): Promise<void> {
  const part = `${dest}.part`;
  const fetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  const every = opts.progressEveryBytes ?? 1 << 20;
  let res: Response;
  try {
    res = await fetchFn(url, { redirect: "follow", ...(opts.signal ? { signal: opts.signal } : {}) });
  } catch {
    throw new DownloadError(opts.signal?.aborted === true ? "aborted" : "http", "no answer");
  }
  if (!res.ok || !res.body) throw new DownloadError("http", `HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared !== opts.bytes) {
    await res.body.cancel();
    throw new DownloadError("size", `the server offers ${declared} bytes, ${opts.bytes} expected`);
  }
  const hash = createHash("sha256");
  const fd = openSync(part, "w", opts.mode ?? 0o644);
  let done = 0;
  let told = 0;
  let ok = false;
  try {
    const reader = res.body.getReader();
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        throw new DownloadError(opts.signal?.aborted === true ? "aborted" : "http", "the connection was cut");
      }
      if (chunk.done) break;
      done += chunk.value.byteLength;
      if (done > opts.bytes) {
        await reader.cancel();
        throw new DownloadError("size", `more than ${opts.bytes} bytes`);
      }
      hash.update(chunk.value);
      try {
        for (let off = 0; off < chunk.value.byteLength; ) off += writeSync(fd, chunk.value, off);
      } catch {
        await reader.cancel();
        throw new DownloadError("io", "could not write the file");
      }
      if (done - told >= every) {
        told = done;
        opts.onProgress?.(done, opts.bytes);
      }
    }
    if (done !== opts.bytes) throw new DownloadError("size", `${done} bytes, ${opts.bytes} expected`);
    if (hash.digest("hex") !== opts.sha256.toLowerCase()) throw new DownloadError("sha256", "the file does not match its SHA-256");
    ok = true;
  } finally {
    closeSync(fd);
    if (!ok) rmSync(part, { force: true });
  }
  renameSync(part, dest);
  opts.onProgress?.(done, opts.bytes);
}

/** Plain files directly in `dir` with their sizes; [] when the folder is missing or unreadable. */
export function listFiles(dir: string): { name: string; bytes: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: { name: string; bytes: number }[] = [];
  for (const name of names.sort()) {
    try {
      const st = statSync(`${dir}/${name}`);
      if (st.isFile()) out.push({ name, bytes: st.size });
    } catch {
      // gone meanwhile: not listed
    }
  }
  return out;
}

/** Deletes a file; nothing happens when it is not there. */
export function removeFile(path: string): void {
  rmSync(path, { force: true });
}
