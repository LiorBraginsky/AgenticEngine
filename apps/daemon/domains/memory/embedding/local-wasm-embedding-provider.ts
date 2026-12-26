import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-web";
import { background, hostEnv } from "@agentic/kernel";
import type { EmbeddingProvider } from "./embedding-provider.js";
import { TextTokenizer } from "./tokenizer.js";

const MODEL_ID = "hotchpotch/bekko-embedding-v1-a8m";
const MODEL_DIR_SLUG = "bekko-embedding-v1-a8m";
const EARLIER_MODEL_DIR_SLUG = "multilingual-e5-small";
const DIMS = 384;
const HF_REVISION = "c721113d59a1d91b447450324f51c4b3332c924a";
const HF_BASE = `https://huggingface.co/${MODEL_ID}/resolve/${HF_REVISION}`;
const FILES = { tokenizer: "tokenizer.json", model: "onnx/model.onnx" };
export const FILE_SHA256: Record<string, string> = {
  [FILES.tokenizer]: "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392",
  [FILES.model]: "96d8cc6199e96357b21b2fb12f6d7ffd2d4abc7b182fe94b5468fbd6dc819af7",
};

export function assertPinnedSha256(file: string, bytes: Uint8Array): void {
  const want = FILE_SHA256[file];
  const got = createHash("sha256").update(bytes).digest("hex");
  if (want === undefined || got !== want) throw new Error(`download integrity check failed for ${file}`);
}

const DOWNLOAD_MAX_MS = 60 * 60_000;
const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 60 * 60_000;

let ortConfigured = false;
function configureOrtOnce(): void {
  if (ortConfigured) return;
  ortConfigured = true;
  const dir = resolveOrtWasmDir(hostEnv(), () => import.meta.resolve("onnxruntime-web"));
  if (dir !== null) ort.env.wasm.wasmPaths = dir;
  ort.env.wasm.numThreads = 1;
}

export function resolveOrtWasmDir(
  env: Record<string, string | undefined>,
  resolvePkg: () => string,
): string | null {
  const override = env["AGENTIC_ORT_WASM_DIR"];
  if (override) return override.endsWith("/") ? override : `${override}/`;
  try {
    return `${dirname(fileURLToPath(resolvePkg()))}/`;
  } catch {
    console.error("[embedding] onnxruntime-web not found (set AGENTIC_ORT_WASM_DIR); lexical-only");
    return null;
  }
}

export class LocalWasmEmbeddingProvider implements EmbeddingProvider {
  readonly id = "local-wasm";
  readonly modelId = MODEL_ID;
  readonly dims = DIMS;

  private readonly now: () => number;
  private readonly modelDir: string;
  private readonly earlierModelDir: string;
  private session: ort.InferenceSession | null = null;
  private tokenizer: TextTokenizer | null = null;
  private ready = false;
  private loading: Promise<void> | null = null;
  private downloading = false;
  private retryMs = FIRST_RETRY_MS;
  private retryAt = 0;
  private loggedUnavailable = false;

  constructor(opts: { dataDir: string; now?: () => number }) {
    this.now = opts.now ?? Date.now;
    this.modelDir = join(opts.dataDir, "models", MODEL_DIR_SLUG);
    this.earlierModelDir = join(opts.dataDir, "models", EARLIER_MODEL_DIR_SLUG);
    configureOrtOnce();
  }

  async warmup(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.doWarmup();
    try {
      await this.loading;
    } finally {
      this.loading = null;
    }
  }

  private async doWarmup(): Promise<void> {
    if (this.ready) return;
    try {
      const tokenizerPath = join(this.modelDir, FILES.tokenizer);
      const modelPath = join(this.modelDir, FILES.model);
      const present = existsSync(tokenizerPath) && existsSync(modelPath);
      if (!present && hostEnv()["AGENTIC_EMBED_AUTODOWNLOAD"] === "1") {
        this.downloading = true;
        await this.downloadModelFiles(tokenizerPath, modelPath).finally(() => { this.downloading = false; });
      }
      await this.loadFromDisk(tokenizerPath, modelPath);
      this.ready = true;
    } catch (err) {
      this.retryAt = this.now() + this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, LAST_RETRY_MS);
      console.error(
        `[embedding] local-wasm model unavailable (${err instanceof Error ? err.message : String(err)}); degrading to lexical-only`,
      );
      this.ready = false;
    }
    if (this.ready) this.removeEarlierModel();
  }

  private removeEarlierModel(): void {
    try {
      rmSync(this.earlierModelDir, { recursive: true, force: true });
    } catch (err) {
      console.error(`[embedding] the earlier model stays on the disk: ${(err as { code?: unknown }).code ?? "unknown error"}`);
    }
  }

  private async loadFromDisk(tokenizerPath: string, modelPath: string): Promise<void> {
    this.tokenizer = await TextTokenizer.fromFile(tokenizerPath);
    this.session = await ort.InferenceSession.create(modelPath, { executionProviders: ["wasm"] });
  }

  private async downloadOne(file: string, destPath: string): Promise<void> {
    const url = `${HF_BASE}/${file}`;
    const partPath = `${destPath}.part`;
    const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MAX_MS) });
    if (!res.ok) throw new Error(`download failed: ${url} (HTTP ${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assertPinnedSha256(file, bytes);
    writeFileSync(partPath, bytes);
    renameSync(partPath, destPath);
  }

  private async downloadModelFiles(tokenizerPath: string, modelPath: string): Promise<void> {
    mkdirSync(this.modelDir, { recursive: true });
    mkdirSync(dirname(modelPath), { recursive: true });
    await this.downloadOne(FILES.tokenizer, tokenizerPath);
    await this.downloadOne(FILES.model, modelPath);
  }

  private async loadFromCacheIfPresent(): Promise<void> {
    if (this.ready) return;
    try {
      const tokenizerPath = join(this.modelDir, FILES.tokenizer);
      const modelPath = join(this.modelDir, FILES.model);
      if (!existsSync(tokenizerPath) || !existsSync(modelPath)) return;
      await this.loadFromDisk(tokenizerPath, modelPath);
      this.ready = true;
    } catch (err) {
      console.error(
        `[embedding] local-wasm lazy cache-load failed (${err instanceof Error ? err.message : String(err)}); degrading to lexical-only`,
      );
      this.ready = false;
    }
  }

  async embed(texts: string[]): Promise<Float32Array[] | null> {
    try {
      if (!this.ready) {
        if (this.loading && !this.downloading) await this.loading;
        else if (!this.loading) await this.loadFromCacheIfPresent();
        if (!this.ready && !this.loading && this.retryAt > 0 && this.now() >= this.retryAt) background(this.warmup(), "embedding");
      }
      if (!this.ready || !this.session || !this.tokenizer) {
        if (!this.loggedUnavailable) {
          this.loggedUnavailable = true;
          console.error("[embedding] local-wasm model not available; degrading to lexical-only");
        }
        return null;
      }
      const vectors: Float32Array[] = [];
      for (const text of texts) {
        if (vectors.length > 0) await new Promise<void>((resolve) => setImmediate(resolve));
        vectors.push(await this.embedOne(text));
      }
      return vectors;
    } catch (err) {
      console.error(
        `[embedding] local-wasm embed failed (${err instanceof Error ? err.message : String(err)}); degrading to lexical-only`,
      );
      return null;
    }
  }

  private async embedOne(text: string): Promise<Float32Array> {
    const session = this.session!;
    const tokenizer = this.tokenizer!;
    const { inputIds, attentionMask } = tokenizer.encode(text);
    const seqLen = inputIds.length;

    const inputIdsTensor = new ort.Tensor("int64", BigInt64Array.from(inputIds.map((x) => BigInt(x))), [1, seqLen]);
    const attentionMaskTensor = new ort.Tensor("int64", BigInt64Array.from(attentionMask.map((x) => BigInt(x))), [1, seqLen]);

    const results = await session.run({
      input_ids: inputIdsTensor,
      attention_mask: attentionMaskTensor,
    });
    const lastHidden = results["last_hidden_state"]!;
    const [, sl, hidden] = lastHidden.dims as [number, number, number];
    const data = lastHidden.data as Float32Array;

    const pooled = new Float32Array(hidden);
    let count = 0;
    for (let t = 0; t < sl; t++) {
      if (!attentionMask[t]) continue;
      count += 1;
      for (let h = 0; h < hidden; h++) pooled[h] = pooled[h]! + data[t * hidden + h]!;
    }
    for (let h = 0; h < hidden; h++) pooled[h] = pooled[h]! / (count || 1);

    let normSq = 0;
    for (let h = 0; h < hidden; h++) normSq += pooled[h]! * pooled[h]!;
    const norm = Math.sqrt(normSq) || 1;
    for (let h = 0; h < hidden; h++) pooled[h] = pooled[h]! / norm;

    return pooled;
  }
}
