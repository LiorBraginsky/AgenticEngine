export interface EmbeddingProvider {
  readonly id: string;
  readonly modelId: string;
  readonly dims: number;
  embed(texts: string[]): Promise<Float32Array[] | null>;
  warmup?(): Promise<void>;
  onReady?(listener: () => void): void;
}
