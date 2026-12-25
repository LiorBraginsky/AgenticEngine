import { memDebug } from "./debug-log.js";
import { savedMonths } from "./fact-dates.js";
import { HybridRanker } from "./embedding/hybrid-ranker.js";
import { REMEMBERED_LABEL, type RetrievedSlice } from "./memory-provider.js";
import type { MemoryStore } from "./store.js";

export const FACTS_CHARS_MAX = 6_000;
const FITTING_SHARE = 2_000;
const NEWEST_SHARE = 600;
const LONG_FACT_CHARS = 1_800;
const LINE_EXTRA = 6;
const QUERY_END_CHARS = 200;
const RANKING_WAIT_MS = 1_000;

interface LiveFact {
  id: string;
  fact: string;
}

const costOf = (f: LiveFact): number => f.fact.length + LINE_EXTRA;
const sizeOf = (facts: readonly LiveFact[]): number => facts.reduce((sum, f) => sum + costOf(f), 0);

export function cutFact(fact: string): string {
  if (fact.length <= LONG_FACT_CHARS) return fact;
  const start = fact.slice(0, LONG_FACT_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  return `${start}… [cut here: ${fact.length - start.length} more characters are saved in Memory]`;
}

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

function newestFirst(store: MemoryStore): { id: string; asked: number }[] {
  return store.rawDb().query(
    `SELECT id, authored_by = 'human' OR distiller_version = 'agent'
              OR id IN (SELECT link FROM action_records WHERE kind = 'remembered' AND outcome = 'done' AND link IS NOT NULL) AS asked
       FROM distilled_facts ORDER BY derived_at DESC, rowid DESC`,
  ).all() as { id: string; asked: number }[];
}

function bothEnds(text: string): string {
  return text.length <= 2 * QUERY_END_CHARS ? text : `${text.slice(0, QUERY_END_CHARS)} ${text.slice(-QUERY_END_CHARS)}`;
}

function lastExchange(store: MemoryStore, threadId: string): string {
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

async function chosenFacts(store: MemoryStore, threadId: string, said: string): Promise<LiveFact[]> {
  const before = liveFacts(store);
  if (sizeOf(before) <= FACTS_CHARS_MAX) return before;

  const until = Date.now() + RANKING_WAIT_MS;
  const bySaid = await rankedIds(store, bothEnds(said), before.length, until);
  await new Promise((done) => setTimeout(done, 0));
  const byExchange = await rankedIds(store, lastExchange(store, threadId), before.length, until);

  const live = liveFacts(store);
  const byId = new Map(live.map((f) => [f.id, { ...f, fact: cutFact(f.fact) }]));
  const recent = newestFirst(store);
  const asked = new Set(recent.filter((r) => r.asked).map((r) => r.id));
  const fitting = twoToOne(bySaid, byExchange);
  const standing = [...new Set([...fitting, ...live.map((f) => f.id)])].filter((id) => asked.has(id));

  const taken = new Set<string>();
  let left = FACTS_CHARS_MAX;
  const take = (ids: readonly string[], share: number): void => {
    let used = 0;
    for (const id of ids) {
      const fact = byId.get(id);
      if (fact === undefined || taken.has(id) || costOf(fact) > Math.min(left, share - used)) continue;
      taken.add(id);
      used += costOf(fact);
      left -= costOf(fact);
    }
  };
  take(recent.filter((r) => r.asked).slice(0, 1).map((r) => r.id), left);
  take(fitting, FITTING_SHARE);
  take(recent.map((r) => r.id), NEWEST_SHARE);
  take(standing, left);
  take([...fitting, ...recent.map((r) => r.id)], left);
  return live.flatMap((f) => (taken.has(f.id) ? [byId.get(f.id)!] : []));
}

export async function factsForTurn(store: MemoryStore, forThreadId: string, said = ""): Promise<RetrievedSlice> {
  const facts = await chosenFacts(store, forThreadId, said);
  memDebug("retrieve", {
    forThreadId,
    injected: facts.map((f, i) => ({ id: f.id, factLen: f.fact.length, order: i })),
  });
  const months = savedMonths(store);
  return {
    messages: facts.map((f) => {
      const saved = months.get(f.id);
      return { role: "user" as const, content: `${REMEMBERED_LABEL}${f.fact}`, ...(saved !== undefined ? { saved } : {}) };
    }),
    injectedFactIds: facts.map((f) => f.id),
  };
}
