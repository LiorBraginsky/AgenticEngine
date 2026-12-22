import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as ort from "onnxruntime-web";
import { hostEnv } from "@agentic/kernel";
import type { EmbeddingProvider } from "./embedding-provider.js";
import { XlmRobertaTokenizer } from "./tokenizer.js";

const MODEL_ID = "Xenova/multilingual-e5-small";
const MODEL_DIR_SLUG = "multilingual-e5-small";
const DIMS = 384;
const HF_REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
const HF_BASE = `https://huggingface.co/Xenova/multilingual-e5-small/resolve/${HF_REVISION}`;
const FILES = { tokenizer: "tokenizer.json", model: "onnx/model_quantized.onnx" };
export const FILE_SHA256: Record<string, string> = {
  [FILES.tokenizer]: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
  [FILES.model]: "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
};

export function assertPinnedSha256(file: string, bytes: Uint8Array): void {
  const want = FILE_SHA256[file];
  const got = createHash("sha256").update(bytes).digest("hex");
  if (want === undefined || got !== want) throw new Error(`download integrity check failed for ${file}`);
}
const DOC_PREFIX = "passage: ";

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

  private readonly modelDir: string;
  private session: ort.InferenceSession | null = null;
  private tokenizer: XlmRobertaTokenizer | null = null;
  private ready = false;
  private loading: Promise<void> | null = null;
  private loggedUnavailable = false;

  constructor(opts: { dataDir: string }) {
    this.modelDir = join(opts.dataDir, "models", MODEL_DIR_SLUG);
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
        await this.downloadModelFiles(tokenizerPath, modelPath);
      }
      await this.loadFromDisk(tokenizerPath, modelPath);
      this.ready = true;
    } catch (err) {
      console.error(
        `[embedding] local-wasm model unavailable (${err instanceof Error ? err.message : String(err)}); degrading to lexical-only`,
      );
      this.ready = false;
    }
  }

  private async loadFromDisk(tokenizerPath: string, modelPath: string): Promise<void> {
    this.tokenizer = await XlmRobertaTokenizer.fromFile(tokenizerPath);
    this.session = await ort.InferenceSession.create(modelPath, { executionProviders: ["wasm"] });
  }

  private async downloadOne(file: string, destPath: string): Promise<void> {
    const url = `${HF_BASE}/${file}`;
    const partPath = `${destPath}.part`;
    const res = await fetch(url);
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
        if (this.loading) await this.loading;
        else await this.loadFromCacheIfPresent();
      }
      if (!this.ready || !this.session || !this.tokenizer) {
        if (!this.loggedUnavailable) {
          this.loggedUnavailable = true;
          console.error("[embedding] local-wasm model not available; degrading to lexical-only");
        }
        return null;
      }
      const vectors: Float32Array[] = [];
      for (const text of texts) vectors.push(await this.embedOne(text));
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
    const { inputIds, attentionMask } = tokenizer.encode(DOC_PREFIX + text);
    const seqLen = inputIds.length;

    const inputIdsTensor = new ort.Tensor("int64", BigInt64Array.from(inputIds.map((x) => BigInt(x))), [1, seqLen]);
    const attentionMaskTensor = new ort.Tensor("int64", BigInt64Array.from(attentionMask.map((x) => BigInt(x))), [1, seqLen]);
    const tokenTypeIdsTensor = new ort.Tensor("int64", new BigInt64Array(seqLen).fill(0n), [1, seqLen]);

    const results = await session.run({
      input_ids: inputIdsTensor,
      attention_mask: attentionMaskTensor,
      token_type_ids: tokenTypeIdsTensor,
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
