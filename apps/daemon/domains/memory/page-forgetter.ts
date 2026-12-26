import type { ConversationPages } from "./conversation-page.js";
import type { SummariesSetting } from "./day-records.js";
import type { EmbeddingProvider } from "./embedding/embedding-provider.js";
import { cosine } from "./embedding/hybrid-ranker.js";
import { decodeVector } from "./embedding/vector-codec.js";
import type { MemoryStore } from "./store.js";

const SAME_MEANING = 0.35;
const SAME_WITH_SHARED_WORD = 0.3;
const FIRST_PAGE_MESSAGES_MAX = 160;
const COMMON_WORD_SHARE = 0.3;
const COMMON_WORD_MESSAGES = 20;

export interface PageForgetterOptions {
  pages: ConversationPages;
  store: Pick<MemoryStore, "readFactById" | "readMessageVectors">;
  embedding: Pick<EmbeddingProvider, "embed" | "modelId"> | null;
  setting: () => SummariesSetting;
}

export class PageForgetter {
  private readonly pending = new Map<string, Promise<void>>();
  private stopped = false;
  private work: Promise<void> = Promise.resolve();

  constructor(private readonly opts: PageForgetterOptions) {}

  forget(factId: string, text: string): Promise<void> {
    const waiting = this.pending.get(factId);
    if (waiting) return waiting;
    const done = this.work.then(async () => {
      try {
        if (this.opts.store.readFactById(factId) === null) await this.sweep(text);
      } catch (err) {
        console.error(`[memory] a forgotten fact may still be on the conversation page: ${(err as { code?: unknown } | null)?.code ?? "unknown error"}`);
      } finally {
        this.pending.delete(factId);
      }
    });
    this.pending.set(factId, done);
    this.work = done;
    return done;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.work;
  }

  private async sweep(fact: string): Promise<void> {
    const { pages, store, embedding, setting } = this.opts;
    const { on, since } = setting();
    if (!on || since === null) return;
    const threads = pages.threads(since).map((thread) => {
      const last = pages.lastTurn(thread) ?? -1;
      const afterTurn = pages.read(thread)?.throughTurn ?? Math.max(-1, last - FIRST_PAGE_MESSAGES_MAX);
      return { thread, messages: pages.messages(thread, { afterTurn, throughTurn: last, since, max: -1 }) };
    });
    const words = wordStarts(fact);
    const rare = rareAmong(words, threads.flatMap((t) => t.messages.map((m) => m.text)));
    const sharedWords = (text: string): string[] => [...wordStarts(text)].filter((w) => words.has(w));
    const sharesWord = (text: string): boolean => sharedWords(text).length > 0;
    const sameByWords = (text: string): boolean => {
      const shared = sharedWords(text);
      return shared.some((w) => rare.has(w)) || (shared.length > 0 && shared.length * 2 >= words.size);
    };
    const meaning = await this.vectorOf(fact);
    const isAbout = async (text: string): Promise<boolean> => {
      const other = meaning && (await this.vectorOf(text));
      return other === undefined ? sameByWords(text) : cosine(meaning!, other) >= (sharesWord(text) ? SAME_WITH_SHARED_WORD : SAME_MEANING);
    };
    const saved = new Map(meaning && embedding ? store.readMessageVectors(embedding.modelId).map((v) => [v.id, v]) : []);

    for (const { thread, messages } of threads) {
      for (const m of messages) {
        const vector = saved.get(m.id);
        let about = vector === undefined ? await isAbout(m.text) : cosine(meaning!, decodeVector(vector.vector, vector.dims)) >= SAME_MEANING;
        for (const part of about ? [] : sentences(m.text).filter(sharesWord)) about ||= await isAbout(part);
        if (about) pages.skipMessages([m.id]);
      }
      for (const l of pages.read(thread)?.lines ?? []) if (await isAbout(l.text)) pages.removeLines([l.id]);
    }
  }

  private async vectorOf(text: string): Promise<Float32Array | undefined> {
    if (this.opts.embedding === null || this.stopped) return undefined;
    await new Promise<void>((resolve) => setImmediate(resolve));
    return (await this.opts.embedding.embed([text]).catch(() => null))?.[0];
  }
}

function rareAmong(words: ReadonlySet<string>, texts: readonly string[]): ReadonlySet<string> {
  if (texts.length < COMMON_WORD_MESSAGES) return words;
  const found = texts.map(wordStarts);
  return new Set([...words].filter((w) => found.filter((f) => f.has(w)).length <= texts.length * COMMON_WORD_SHARE));
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?…。！？])\s+|\n+/u).map((s) => s.trim()).filter((s) => s !== "");
}

function wordStarts(text: string): Set<string> {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  return new Set(words.map((w) => w.slice(0, Math.min(5, Math.max(4, w.length - 1)))));
}
