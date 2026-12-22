import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError, downloadToFile, listFiles, removeFile } from "./download.js";

const body = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
const sha = createHash("sha256").update(body).digest("hex");
let server: ReturnType<typeof Bun.serve>;
let mode: "ok" | "short" | "redirect" = "ok";
let dir: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (mode === "redirect" && path === "/start") return Response.redirect(`http://127.0.0.1:${server.port}/file`, 302);
      if (mode === "short") return new Response(body.slice(0, 1000));
      return new Response(body);
    },
  });
});
afterAll(async () => {
  await server.stop(true);
});
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  mode = "ok";
});
const fresh = (): string => (dir = mkdtempSync(join(tmpdir(), "dl-")));
const url = (p = "/file"): string => `http://127.0.0.1:${server.port}${p}`;

test("a file with the pinned size and SHA-256 lands at dest, with progress up to the end; no .part is left", async () => {
  const dest = join(fresh(), "m.gguf");
  const seen: number[] = [];
  await downloadToFile(url(), dest, { bytes: body.byteLength, sha256: sha, onProgress: (d) => seen.push(d) });
  expect(new Uint8Array(readFileSync(dest))).toEqual(body);
  expect(existsSync(`${dest}.part`)).toBe(false);
  expect(seen.at(-1)).toBe(body.byteLength);
  expect(seen.length).toBeGreaterThan(1);
});

test("until the whole file is checked, dest keeps what it had: during the download and after a failed one", async () => {
  const dest = join(fresh(), "m.gguf");
  writeFileSync(dest, "earlier good file");
  const during: string[] = [];
  const look = (done: number): void => {
    if (done < body.byteLength) during.push(readFileSync(dest, "utf8"));
  };
  const failed = downloadToFile(url(), dest, { bytes: body.byteLength, sha256: "0".repeat(64), progressEveryBytes: 1, onProgress: look });
  await expect(failed).rejects.toBeInstanceOf(DownloadError);
  expect(readFileSync(dest, "utf8")).toBe("earlier good file");
  await downloadToFile(url(), dest, { bytes: body.byteLength, sha256: sha, progressEveryBytes: 1, onProgress: look });
  expect(during.length).toBeGreaterThan(1);
  expect(new Set(during)).toEqual(new Set(["earlier good file"]));
  expect(new Uint8Array(readFileSync(dest))).toEqual(body);
});

test("a redirect to the file is followed", async () => {
  mode = "redirect";
  const dest = join(fresh(), "m.gguf");
  await downloadToFile(url("/start"), dest, { bytes: body.byteLength, sha256: sha });
  expect(existsSync(dest)).toBe(true);
});

test("a wrong SHA-256, a wrong size or a short body leaves nothing behind", async () => {
  const d = fresh();
  const dest = join(d, "m.gguf");
  const reason = async (p: Promise<void>): Promise<string> => p.then(() => "ok", (e: unknown) => (e instanceof DownloadError ? e.reason : "other"));
  expect(await reason(downloadToFile(url(), dest, { bytes: body.byteLength, sha256: "0".repeat(64) }))).toBe("sha256");
  expect(await reason(downloadToFile(url(), dest, { bytes: 10, sha256: sha }))).toBe("size");
  mode = "short";
  expect(await reason(downloadToFile(url(), dest, { bytes: body.byteLength, sha256: sha }))).toBe("size");
  expect(listFiles(d)).toEqual([]);
});

test("an abort stops the download and leaves nothing", async () => {
  const d = fresh();
  const ctrl = new AbortController();
  const p = downloadToFile(url(), join(d, "m.gguf"), {
    bytes: body.byteLength,
    sha256: sha,
    progressEveryBytes: 1,
    signal: ctrl.signal,
    onProgress: () => ctrl.abort(),
  });
  await expect(p).rejects.toBeInstanceOf(DownloadError);
  expect(listFiles(d)).toEqual([]);
});

test("listFiles lists plain files with sizes; removeFile deletes and ignores a missing file", () => {
  const d = fresh();
  writeFileSync(join(d, "b.gguf"), "12345");
  writeFileSync(join(d, "a.gguf"), "1");
  expect(listFiles(d)).toEqual([{ name: "a.gguf", bytes: 1 }, { name: "b.gguf", bytes: 5 }]);
  removeFile(join(d, "a.gguf"));
  removeFile(join(d, "nope"));
  expect(listFiles(d).map((f) => f.name)).toEqual(["b.gguf"]);
  expect(listFiles(join(d, "missing"))).toEqual([]);
});
