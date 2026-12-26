import type { SummariesSetting } from "./day-records.js";
import type { EmbeddingProvider } from "./embedding/embedding-provider.js";
import { bothEnds, lastExchange } from "./facts-for-turn.js";
import type { PeriodLine } from "./period-records.js";
import type { MemoryStore } from "./store.js";

const LINES_MAX = 3;
const CHARS_MAX = 600;
const LEAST_NEARNESS = 0.25;
const SHORT_REPLY_CHARS = 20;
const WAIT_MS = 300;

export interface RecordsForTurnOptions {
  store: MemoryStore;
  embedding: Pick<EmbeddingProvider, "embed" | "modelId"> | null;
  setting: () => SummariesSetting;
  waitMs?: number;
}

export type RecordSearch = (threadId: string, said: string) => Promise<readonly PeriodLine[]>;

export function recordSearch({ store, embedding, setting, waitMs = WAIT_MS }: RecordsForTurnOptions): RecordSearch {
  return async (threadId, said) => {
    const vectors = store.periodRecords?.vectors;
    if (!vectors || embedding === null || said.trim() === "" || !setting().on) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), waitMs); });
    try {
      if (!vectors.any(embedding.modelId)) return [];
      const about = said.trim().length <= SHORT_REPLY_CHARS ? [said, `${lastExchange(store, threadId)} ${said}`] : [bothEnds(said)];
      const meanings = await Promise.race([embedding.embed(about).catch(() => null), late]);
      return meanings === null ? [] : vectors.nearInOwnWords(embedding.modelId, meanings, LEAST_NEARNESS);
    } catch (err) {
      console.error(`[memory] past days were not searched for this reply: ${(err as { code?: unknown } | null)?.code ?? "unknown error"}`);
      return [];
    } finally {
      clearTimeout(timer);
    }
  };
}

export function fittingRecords(nearest: readonly PeriodLine[], firstDayInView: string | undefined): PeriodLine[] {
  const picked: PeriodLine[] = [];
  let chars = 0;
  for (const line of nearest) {
    if (picked.length === LINES_MAX) break;
    if (firstDayInView !== undefined && line.day >= firstDayInView) continue;
    if (chars + line.text.length > CHARS_MAX || picked.some((p) => p.text === line.text)) continue;
    picked.push(line);
    chars += line.text.length;
  }
  return picked.sort((a, b) => a.day.localeCompare(b.day));
}
