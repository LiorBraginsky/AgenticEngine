import { test, expect, spyOn } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ort from "onnxruntime-web";
import { XlmRobertaTokenizer } from "./tokenizer.js";
import { LocalWasmEmbeddingProvider, resolveOrtWasmDir } from "./local-wasm-embedding-provider.js";

test("doWarmup early-exits when already ready — a second warmup builds no second InferenceSession", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "warmup-guard-"));
  const modelDir = join(dataDir, "models", "multilingual-e5-small");
  mkdirSync(join(modelDir, "onnx"), { recursive: true });
  writeFileSync(join(modelDir, "tokenizer.json"), "{}");
  writeFileSync(join(modelDir, "onnx", "model_quantized.onnx"), "stub");

  const createSpy = spyOn(ort.InferenceSession, "create").mockImplementation(async () => ({} as unknown as ort.InferenceSession));
  const tokSpy = spyOn(XlmRobertaTokenizer, "fromFile").mockImplementation(async () => ({} as unknown as XlmRobertaTokenizer));
  try {
    const p = new LocalWasmEmbeddingProvider({ dataDir });
    await p.warmup();
    await p.warmup(); // second, post-ready — must NOT rebuild
    expect(createSpy).toHaveBeenCalledTimes(1); // RED (pre-fix): 2
  } finally {
    createSpy.mockRestore();
    tokSpy.mockRestore();
  }
});

// Packaged app (bundle-daemon-sidecar): a compiled binary has no node_modules, so the shell
// points the daemon at the bundled ort files with AGENTIC_ORT_WASM_DIR.
test("resolveOrtWasmDir: AGENTIC_ORT_WASM_DIR wins and gets a trailing slash", () => {
  const pkg = () => "file:///repo/node_modules/onnxruntime-web/dist/ort.node.min.js";
  expect(resolveOrtWasmDir({ AGENTIC_ORT_WASM_DIR: "/App/Resources/ort-wasm" }, pkg)).toBe("/App/Resources/ort-wasm/");
  expect(resolveOrtWasmDir({ AGENTIC_ORT_WASM_DIR: "/x/" }, pkg)).toBe("/x/");
});

test("resolveOrtWasmDir: falls back to the installed package's dist/", () => {
  const pkg = () => "file:///repo/node_modules/onnxruntime-web/dist/ort.node.min.js";
  expect(resolveOrtWasmDir({}, pkg)).toBe("/repo/node_modules/onnxruntime-web/dist/");
});

test("resolveOrtWasmDir: an unresolvable package is null, not a throw (compiled binary, no override)", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const pkg = () => {
      throw new Error("Cannot find package 'onnxruntime-web' from '/$bunfs/root/agentic-daemon'");
    };
    expect(resolveOrtWasmDir({}, pkg)).toBeNull();
  } finally {
    err.mockRestore();
  }
});

// Memory audit 2026-12-10: the packaged app downloads the model on first start; only the pinned
// bytes may load.
test("download integrity: wrong bytes or an unknown file are refused", async () => {
  const { assertPinnedSha256, FILE_SHA256 } = await import("./local-wasm-embedding-provider.js");
  expect(Object.keys(FILE_SHA256).sort()).toEqual(["onnx/model_quantized.onnx", "tokenizer.json"]);
  expect(() => assertPinnedSha256("tokenizer.json", new TextEncoder().encode("{}"))).toThrow(/integrity/);
  expect(() => assertPinnedSha256("other.bin", new Uint8Array())).toThrow(/integrity/);
});

test("a downloaded model file whose bytes are not the pinned ones is neither kept on disk nor loaded", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tampered-download-"));
  const saved = process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
  process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = "1";
  const download = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("tampered")) as unknown as typeof fetch);
  const session = spyOn(ort.InferenceSession, "create").mockImplementation(async () => ({}) as unknown as ort.InferenceSession);
  const tokenizer = spyOn(XlmRobertaTokenizer, "fromFile").mockImplementation(async () => ({}) as unknown as XlmRobertaTokenizer);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await new LocalWasmEmbeddingProvider({ dataDir }).warmup();
    expect(download).toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
    expect(existsSync(join(dataDir, "models", "multilingual-e5-small", "tokenizer.json"))).toBe(false);
  } finally {
    for (const spy of [download, session, tokenizer, log]) spy.mockRestore();
    if (saved === undefined) delete process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
    else process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = saved;
    rmSync(dataDir, { recursive: true, force: true });
  }
});
