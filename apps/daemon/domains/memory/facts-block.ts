import { savedMonths } from "./fact-dates.js";
import type { MemoryStore } from "./store.js";

export const BLOCK_CHARS_MAX = 6_000;
export const LOCAL_BLOCK_CHARS_MAX = 1_900;
export const LATE_CHARS_MAX = 1_500;
const LATE_SHARE = 1 / 4;
const NEWEST_SHARE = 300;
const LONG_FACT_CHARS = 900;
const LINE_EXTRA = 6;
const KEPT_MS = 5 * 60_000;

export interface LiveFact {
  id: string;
  fact: string;
  saved?: string;
}

interface Block {
  facts: LiveFact[];
  whole: ReadonlyMap<string, string>;
  charsMax: number;
  usedAt: number;
}

const costOf = (f: LiveFact): number => f.fact.length + LINE_EXTRA;
export const sizeOf = (facts: readonly LiveFact[]): number => facts.reduce((sum, f) => sum + costOf(f), 0);

export function cutFact(fact: string): string {
  if (fact.length <= LONG_FACT_CHARS) return fact;
  const start = fact.slice(0, LONG_FACT_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  return `${start}… [cut here: ${fact.length - start.length} more characters are saved in Memory]`;
}

const cut = (f: LiveFact): LiveFact => ({ ...f, fact: cutFact(f.fact) });

function newestFirst(store: MemoryStore): { id: string; asked: number }[] {
  return store.rawDb().query(
    `SELECT id, authored_by = 'human' OR distiller_version = 'agent'
              OR id IN (SELECT link FROM action_records WHERE kind = 'remembered' AND outcome = 'done' AND link IS NOT NULL) AS asked
       FROM distilled_facts ORDER BY derived_at DESC, rowid DESC`,
  ).all() as { id: string; asked: number }[];
}

function lasting(store: MemoryStore, live: readonly LiveFact[], charsMax: number): LiveFact[] {
  if (sizeOf(live) <= charsMax) return [...live];
  const byId = new Map(live.map((f) => [f.id, cut(f)]));
  const recent = newestFirst(store);
  const asked = recent.filter((r) => r.asked);
  const taken = new Set<string>();
  let left = charsMax;
  const take = (rows: readonly { id: string }[], share: number): void => {
    let used = 0;
    for (const { id } of rows) {
      const fact = byId.get(id);
      if (fact === undefined || taken.has(id) || costOf(fact) > Math.min(left, share - used)) continue;
      taken.add(id);
      used += costOf(fact);
      left -= costOf(fact);
    }
  };
  take(asked.slice(0, 1), left);
  take(recent, NEWEST_SHARE);
  take(asked, left);
  take(recent, left);
  return live.flatMap((f) => (taken.has(f.id) ? [byId.get(f.id)!] : []));
}

export class FactsBlocks {
  private readonly blocks = new Map<string, Block>();

  constructor(
    private readonly limit: () => number = () => BLOCK_CHARS_MAX,
    private readonly now: () => number = Date.now,
  ) {}

  holdsAll(live: readonly LiveFact[]): boolean {
    return sizeOf(live) <= this.limit();
  }

  forTurn(store: MemoryStore, threadId: string, live: readonly LiveFact[]): { block: LiveFact[]; late: LiveFact[] } {
    const at = this.now();
    const charsMax = this.limit();
    for (const [id, b] of this.blocks) if (at - b.usedAt >= KEPT_MS) this.blocks.delete(id);
    const held = this.blocks.get(threadId);
    if (held !== undefined && held.charsMax === charsMax) {
      const text = new Map(live.map((f) => [f.id, f.fact]));
      const late = live.filter((f) => held.whole.get(f.id) !== f.fact).map(cut);
      if (held.facts.every((f) => text.get(f.id) === held.whole.get(f.id)) && sizeOf(late) <= Math.min(LATE_CHARS_MAX, charsMax * LATE_SHARE)) {
        held.usedAt = at;
        return { block: held.facts, late };
      }
    }
    const months = savedMonths(store);
    const block = lasting(store, live, charsMax).map((f) => {
      const saved = months.get(f.id);
      return saved === undefined ? f : { ...f, saved };
    });
    this.blocks.set(threadId, { facts: block, whole: new Map(live.map((f) => [f.id, f.fact])), charsMax, usedAt: at });
    return { block, late: [] };
  }

  turnEnded(threadId: string): void {
    const held = this.blocks.get(threadId);
    if (held !== undefined) held.usedAt = this.now();
  }
}
