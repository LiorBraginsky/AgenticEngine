import { memDebug } from "./debug-log.js";
import { cutFact, FactsBlocks, type LiveFact } from "./facts-block.js";
import { savedMonths } from "./fact-dates.js";
import { HybridRanker } from "./embedding/hybrid-ranker.js";
import { REMEMBERED_LABEL, type RetrievedSlice } from "./memory-provider.js";
import type { MemoryStore } from "./store.js";

export const FOUND_CHARS_MAX = 600;
const QUERY_END_CHARS = 200;
const RANKING_WAIT_MS = 1_000;

const CUT_MARK = /…?\s*\[cut here:[^\]]*\]/;

export function withUnseenRest(corrected: string, fact: string): string | null {
  const shown = cutFact(fact);
  if (shown === fact) return corrected;
  if (!CUT_MARK.test(corrected)) return null;
  const rest = fact.slice(shown.lastIndexOf("… [cut here:"));
  return corrected.replace(CUT_MARK, () => rest);
}

function liveFacts(store: MemoryStore): LiveFact[] {
  const erased = new Set(
    (store.rawDb().query("SELECT DISTINCT target_message_id AS id FROM mutations WHERE kind = 'tombstone'").all() as { id: string }[]).map((r) => r.id),
  );
  return store.readInjectableFacts(Number.MAX_SAFE_INTEGER).filter((f) => !erased.has(f.provenance));
}

export function bothEnds(text: string): string {
  return text.length <= 2 * QUERY_END_CHARS ? text : `${text.slice(0, QUERY_END_CHARS)} ${text.slice(-QUERY_END_CHARS)}`;
}

export function lastExchange(store: MemoryStore, threadId: string): string {
  const rows = store.rawDb()
    .query("SELECT content FROM messages WHERE thread_id = ? ORDER BY turn_index DESC LIMIT 2")
    .all(threadId) as { content: string }[];
  return rows.reverse().map((r) => r.content.slice(-QUERY_END_CHARS)).join(" ");
}

async function rankedIds(store: MemoryStore, query: string, k: number, until: number): Promise<string[]> {
  if (query.trim() === "") return [];
  const byWords = (): Promise<{ id: string }[]> => new HybridRanker(store, null).searchFacts(query, k);
  const waitMs = until - Date.now();
  if (!store.factRanker || waitMs <= 0) return (await byWords()).map((h) => h.id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), waitMs); });
  try {
    const hits = await Promise.race([store.factRanker.searchFacts(query, k).catch(() => undefined), late]);
    return (hits ?? (await byWords())).map((h) => h.id);
  } finally {
    clearTimeout(timer);
  }
}

function twoToOne(first: readonly string[], second: readonly string[]): string[] {
  const steps = Math.max(Math.ceil(first.length / 2), second.length);
  return [...new Set(Array.from({ length: steps }, (_, i) => [...first.slice(2 * i, 2 * i + 2), ...second.slice(i, i + 1)]).flat())];
}

async function fittingIds(store: MemoryStore, threadId: string, said: string, k: number): Promise<string[]> {
  const until = Date.now() + RANKING_WAIT_MS;
  const bySaid = await rankedIds(store, bothEnds(said), k, until);
  await new Promise((done) => setTimeout(done, 0));
  return twoToOne(bySaid, await rankedIds(store, lastExchange(store, threadId), k, until));
}

function found(fitting: readonly string[], live: readonly LiveFact[], shown: ReadonlySet<string>): LiveFact[] {
  const byId = new Map(live.filter((f) => !shown.has(f.id)).map((f) => [f.id, { ...f, fact: cutFact(f.fact) }]));
  const picked: LiveFact[] = [];
  let used = 0;
  for (const id of fitting) {
    const fact = byId.get(id);
    if (fact === undefined || (picked.length > 0 && used + fact.fact.length > FOUND_CHARS_MAX)) continue;
    picked.push(fact);
    used += fact.fact.length;
  }
  return picked;
}

export async function factsForTurn(store: MemoryStore, forThreadId: string, said = "", blocks = new FactsBlocks()): Promise<RetrievedSlice> {
  const before = liveFacts(store);
  const fitting = blocks.holdsAll(before) ? [] : await fittingIds(store, forThreadId, said, before.length);
  const live = liveFacts(store);
  const { block, late } = blocks.forTurn(store, forThreadId, live);
  const facts = [...block, ...late];
  facts.push(...found(fitting, live, new Set(facts.map((f) => f.id))));
  memDebug("retrieve", {
    forThreadId,
    lasting: block.length,
    injected: facts.map((f, i) => ({ id: f.id, factLen: f.fact.length, order: i })),
  });
  const months = savedMonths(store);
  return {
    messages: facts.map((f) => {
      const saved = f.saved ?? months.get(f.id);
      return { role: "user" as const, content: `${REMEMBERED_LABEL}${f.fact}`, ...(saved !== undefined ? { saved } : {}) };
    }),
    injectedFactIds: facts.map((f) => f.id),
    lastingCount: block.length,
  };
}
