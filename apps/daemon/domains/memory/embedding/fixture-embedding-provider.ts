import type { EmbeddingProvider } from "./embedding-provider.js";

export interface FixtureEmbeddingProviderOptions {
  dims?: number;
  modelId?: string;
  onEmbed?: (texts: string[]) => void;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function xorshift32(seed: number): () => number {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0xffffffff;
  };
}

export class FixtureEmbeddingProvider implements EmbeddingProvider {
  readonly id = "fixture";
  readonly modelId: string;
  readonly dims: number;
  private readonly onEmbedHook?: (texts: string[]) => void;

  constructor(opts?: FixtureEmbeddingProviderOptions) {
    this.dims = opts?.dims ?? 8;
    this.modelId = opts?.modelId ?? "fixture-v1";
    this.onEmbedHook = opts?.onEmbed;
  }

  async embed(texts: string[]): Promise<Float32Array[] | null> {
    this.onEmbedHook?.(texts);
    return texts.map((t) => this.vectorFor(t));
  }

  private vectorFor(text: string): Float32Array {
    const rand = xorshift32(fnv1a(text));
    const v = new Float32Array(this.dims);
    for (let i = 0; i < this.dims; i++) v[i] = rand() * 2 - 1;
    let normSq = 0;
    for (let i = 0; i < this.dims; i++) normSq += v[i]! * v[i]!;
    const norm = Math.sqrt(normSq) || 1;
    for (let i = 0; i < this.dims; i++) v[i] = v[i]! / norm;
    return v;
  }
}
