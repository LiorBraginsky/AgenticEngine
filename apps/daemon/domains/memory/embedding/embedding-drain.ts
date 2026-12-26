import { background } from "@agentic/kernel";
import type { MemoryStore } from "../store.js";
import type { EmbeddingProvider } from "./embedding-provider.js";
import { encodeVector } from "./vector-codec.js";

export interface DrainResult {
  factsEmbedded: number;
  messagesEmbedded: number;
}

const DEFAULT_BATCH_SIZE = 32;
const DEFAULT_DEBOUNCE_MS = 50;

export class EmbeddingDrain {
  private readonly batchSize: number;
  private readonly debounceMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private rerun = false;
  private stopped = false;

  constructor(
    private readonly store: MemoryStore,
    private readonly provider: EmbeddingProvider | null,
    opts?: { batchSize?: number; debounceMs?: number },
  ) {
    this.batchSize = opts?.batchSize ?? DEFAULT_BATCH_SIZE;
    this.debounceMs = opts?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  kick(): void {
    if (this.provider === null || this.stopped) return;
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      background(this.drain(), "embedding");
    }, this.debounceMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async drain(): Promise<DrainResult> {
    if (this.provider === null) return { factsEmbedded: 0, messagesEmbedded: 0 };
    if (this.running) {
      this.rerun = true;
      return { factsEmbedded: 0, messagesEmbedded: 0 };
    }
    this.running = true;
    try {
      const result = await this.drainOnce();
      while (this.rerun) {
        this.rerun = false;
        const again = await this.drainOnce();
        result.factsEmbedded += again.factsEmbedded;
        result.messagesEmbedded += again.messagesEmbedded;
      }
      return result;
    } catch (err) {
      console.error(`[embedding] drain failed (${err instanceof Error ? err.message : String(err)}); stopping this pass`);
      return { factsEmbedded: 0, messagesEmbedded: 0 };
    } finally {
      this.running = false;
    }
  }

  private async drainOnce(): Promise<DrainResult> {
    const provider = this.provider!;
    const factsEmbedded = await this.drainLeg(
      (limit) => this.store.pendingFactEmbeddings(provider.modelId, limit).map((p) => ({ id: p.id, text: p.fact })),
      (id, vec, text) => this.store.upsertFactEmbedding(id, provider.modelId, provider.dims, encodeVector(vec), text),
    );
    const messagesEmbedded = await this.drainLeg(
      (limit) => this.store.pendingMessageEmbeddings(provider.modelId, limit).map((p) => ({ id: p.id, text: p.content })),
      (id, vec, text) => this.store.upsertMessageEmbedding(id, provider.modelId, provider.dims, encodeVector(vec), text),
    );
    const lines = this.store.periodRecords?.vectors;
    if (lines) {
      await this.drainLeg(
        (limit) => lines.pending(provider.modelId, limit),
        (id, vec, text) => lines.save(id, provider.modelId, provider.dims, encodeVector(vec), text),
      );
    }
    return { factsEmbedded, messagesEmbedded };
  }

  private async drainLeg(
    scan: (limit: number) => { id: string; text: string }[],
    upsert: (id: string, vec: Float32Array, text: string) => "written" | "skipped",
  ): Promise<number> {
    const provider = this.provider!;
    const skipped = new Set<string>();
    let embedded = 0;
    for (;;) {
      const pending = scan(this.batchSize).filter((r) => !skipped.has(r.id));
      if (pending.length === 0) break;
      const vectors = await provider.embed(pending.map((r) => r.text));
      if (vectors !== null) {
        pending.forEach((row, i) => {
          if (upsert(row.id, vectors[i]!, row.text) === "written") embedded++;
        });
        continue;
      }
      let wroteAny = false;
      for (const row of pending) {
        const single = await provider.embed([row.text]);
        const vec = single?.[0];
        if (!vec) {
          skipped.add(row.id);
          continue;
        }
        if (upsert(row.id, vec, row.text) === "written") embedded++;
        wroteAny = true;
      }
      if (!wroteAny) break;
    }
    return embedded;
  }
}
