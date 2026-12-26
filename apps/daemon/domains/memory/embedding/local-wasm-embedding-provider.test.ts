import { test, expect, spyOn } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ort from "onnxruntime-web";
import { TextTokenizer } from "./tokenizer.js";
import { LocalWasmEmbeddingProvider, resolveOrtWasmDir } from "./local-wasm-embedding-provider.js";

test("doWarmup early-exits when already ready — a second warmup builds no second InferenceSession", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "warmup-guard-"));
  const modelDir = join(dataDir, "models", "bekko-embedding-v1-a8m");
  mkdirSync(join(modelDir, "onnx"), { recursive: true });
  writeFileSync(join(modelDir, "tokenizer.json"), "{}");
  writeFileSync(join(modelDir, "onnx", "model.onnx"), "stub");

  const createSpy = spyOn(ort.InferenceSession, "create").mockImplementation(async () => ({} as unknown as ort.InferenceSession));
  const tokSpy = spyOn(TextTokenizer, "fromFile").mockImplementation(async () => ({} as unknown as TextTokenizer));
  try {
    const p = new LocalWasmEmbeddingProvider({ dataDir });
    await p.warmup();
    await p.warmup();
    expect(createSpy).toHaveBeenCalledTimes(1);
  } finally {
    createSpy.mockRestore();
    tokSpy.mockRestore();
  }
});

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

test("download integrity: wrong bytes or an unknown file are refused", async () => {
  const { assertPinnedSha256, FILE_SHA256 } = await import("./local-wasm-embedding-provider.js");
  expect(Object.keys(FILE_SHA256).sort()).toEqual(["onnx/model.onnx", "tokenizer.json"]);
  expect(() => assertPinnedSha256("tokenizer.json", new TextEncoder().encode("{}"))).toThrow(/integrity/);
  expect(() => assertPinnedSha256("other.bin", new Uint8Array())).toThrow(/integrity/);
});

test("a downloaded model file whose bytes are not the pinned ones is neither kept on disk nor loaded", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "tampered-download-"));
  const saved = process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
  process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = "1";
  const download = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("tampered")) as unknown as typeof fetch);
  const session = spyOn(ort.InferenceSession, "create").mockImplementation(async () => ({}) as unknown as ort.InferenceSession);
  const tokenizer = spyOn(TextTokenizer, "fromFile").mockImplementation(async () => ({}) as unknown as TextTokenizer);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await new LocalWasmEmbeddingProvider({ dataDir }).warmup();
    expect(download).toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
    expect(existsSync(join(dataDir, "models", "bekko-embedding-v1-a8m", "tokenizer.json"))).toBe(false);
  } finally {
    for (const spy of [download, session, tokenizer, log]) spy.mockRestore();
    if (saved === undefined) delete process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
    else process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = saved;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

function readyModel(run: (ids: BigInt64Array) => Promise<Float32Array>) {
  const dataDir = mkdtempSync(join(tmpdir(), "ready-model-"));
  const modelDir = join(dataDir, "models", "bekko-embedding-v1-a8m");
  mkdirSync(join(modelDir, "onnx"), { recursive: true });
  writeFileSync(join(modelDir, "tokenizer.json"), "{}");
  writeFileSync(join(modelDir, "onnx", "model.onnx"), "stub");
  const session = {
    run: async (feeds: Record<string, ort.Tensor>) => {
      expect(Object.keys(feeds).sort()).toEqual(["attention_mask", "input_ids"]);
      const data = await run(feeds["input_ids"]!.data as BigInt64Array);
      return { last_hidden_state: { dims: [1, data.length / 2, 2], data } };
    },
  };
  const spies = [
    spyOn(ort.InferenceSession, "create").mockImplementation(async () => session as unknown as ort.InferenceSession),
    spyOn(TextTokenizer, "fromFile").mockImplementation(async () => ({ encode: (t: string) => ({ inputIds: [...t].map((c) => c.charCodeAt(0)), attentionMask: [...t].map(() => 1) }) }) as unknown as TextTokenizer),
  ];
  return { dataDir, close: () => { for (const s of spies) s.mockRestore(); rmSync(dataDir, { recursive: true, force: true }); } };
}

test("the text goes to the model as it is, without the prefix the earlier model needed", async () => {
  const seen: string[] = [];
  const m = readyModel(async (ids) => { seen.push(String.fromCharCode(...[...ids].map(Number))); return new Float32Array(ids.length * 2).fill(1); });
  try {
    await new LocalWasmEmbeddingProvider({ dataDir: m.dataDir }).embed(["Likes tea"]);
    expect(seen).toEqual(["Likes tea"]);
  } finally { m.close(); }
});

test("while many texts are turned into vectors, other work gets its turn between them", async () => {
  const order: string[] = [];
  const m = readyModel(async (ids) => { order.push(`text ${ids.length}`); return new Float32Array(ids.length * 2).fill(1); });
  try {
    const p = new LocalWasmEmbeddingProvider({ dataDir: m.dataDir });
    await p.warmup();
    const done = p.embed(["a", "bb", "ccc"]);
    setImmediate(() => order.push("other work"));
    await done;
    expect(order.indexOf("other work")).toBeGreaterThan(-1);
    expect(order.indexOf("other work")).toBeLessThan(order.indexOf("text 3"));
  } finally { m.close(); }
});

test("the earlier model leaves the disk only once the new one works", async () => {
  const m = readyModel(async () => new Float32Array(2));
  const log = spyOn(console, "error").mockImplementation(() => {});
  const earlier = join(m.dataDir, "models", "multilingual-e5-small");
  try {
    mkdirSync(earlier);
    const create = spyOn(ort.InferenceSession, "create").mockRejectedValueOnce(new Error("broken file"));
    const p = new LocalWasmEmbeddingProvider({ dataDir: m.dataDir });
    await p.warmup();
    expect(create).toHaveBeenCalled();
    expect(existsSync(earlier)).toBe(true);
    await p.warmup();
    expect(existsSync(earlier)).toBe(false);
  } finally { log.mockRestore(); m.close(); }
});

test("vectors of this model are told apart from those of the earlier one", () => {
  const p = new LocalWasmEmbeddingProvider({ dataDir: tmpdir() });
  expect(p.modelId).toBe("hotchpotch/bekko-embedding-v1-a8m");
});

function downloading(answer: () => Promise<Response>) {
  const dataDir = mkdtempSync(join(tmpdir(), "download-"));
  const saved = process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
  process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = "1";
  const download = spyOn(globalThis, "fetch").mockImplementation(answer as unknown as typeof fetch);
  const log = spyOn(console, "error").mockImplementation(() => {});
  return { dataDir, download, close: () => {
    download.mockRestore();
    log.mockRestore();
    if (saved === undefined) delete process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
    else process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = saved;
    rmSync(dataDir, { recursive: true, force: true });
  } };
}

test("a search does not wait for the model to download", async () => {
  let fail: (err: Error) => void = () => {};
  const d = downloading(() => new Promise((_, reject) => { fail = reject; }));
  try {
    const p = new LocalWasmEmbeddingProvider({ dataDir: d.dataDir });
    const warm = p.warmup();
    expect(await p.embed(["tea"])).toBeNull();
    fail(new Error("offline"));
    await warm;
  } finally { d.close(); }
});

test("a download that failed is tried again later, and less and less often", async () => {
  const d = downloading(async () => { throw new Error("offline"); });
  let now = 1_000;
  try {
    const p = new LocalWasmEmbeddingProvider({ dataDir: d.dataDir, now: () => now });
    await p.embed(["tea"]);
    expect(d.download).toHaveBeenCalledTimes(0);
    await p.warmup();
    await p.embed(["tea"]);
    expect(d.download).toHaveBeenCalledTimes(1);
    now += 60_000;
    await p.embed(["tea"]);
    expect(d.download).toHaveBeenCalledTimes(2);
    await p.warmup();
    now += 60_000;
    await p.embed(["tea"]);
    expect(d.download).toHaveBeenCalledTimes(2);
    now += 60_000;
    await p.embed(["tea"]);
    expect(d.download).toHaveBeenCalledTimes(3);
    await p.warmup();
  } finally { d.close(); }
});

test("whoever waits for the model hears of it also when only a later try worked", async () => {
  const m = readyModel(async (ids) => new Float32Array(ids.length * 2).fill(1));
  const log = spyOn(console, "error").mockImplementation(() => {});
  let now = 1_000;
  let ready = 0;
  try {
    const load = spyOn(ort.InferenceSession, "create").mockRejectedValueOnce(new Error("broken file"));
    const p = new LocalWasmEmbeddingProvider({ dataDir: m.dataDir, now: () => now });
    p.onReady(() => { ready++; });
    await p.warmup();
    expect(await p.embed(["tea"])).toBeNull();
    expect({ ready, loads: load.mock.calls.length }).toEqual({ ready: 0, loads: 1 });
    now += 60_000;
    const both = await Promise.all([p.embed(["tea"]), p.embed(["milk"])]);
    expect(both.map((v) => v?.length)).toEqual([1, 1]);
    expect({ ready, loads: load.mock.calls.length }).toEqual({ ready: 1, loads: 2 });
  } finally { log.mockRestore(); m.close(); }
});
