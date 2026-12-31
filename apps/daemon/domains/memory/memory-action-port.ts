import { savedMonths, withoutSavedMark } from "./fact-dates.js";
import { cutFact } from "./facts-block.js";
import { withUnseenRest } from "./facts-for-turn.js";
import type { MemoryStore } from "./store.js";
import type { WriteGate } from "./write-gate.js";
import type { MemoryScanner } from "./scanner/memory-scanner.js";
import { normalizeFactText } from "./normalize-fact-text.js";
import { applyFactOp } from "./apply-fact-op.js";
import { parsePeriod } from "./calendar.js";
import { searchPeriod, type DatedSources } from "./dated-search.js";
import { REDACTION_MARKER } from "./schema.js";
import { capped } from "./action-records.js";
import { localDate } from "./local-day.js";

export const MEMORY_ACTIONS_MAX_PER_TURN = 3;

export const MEMORY_SEARCH_MAX_PER_TURN = 3;
const SEARCH_RESULT_CAP = 8;
const DATED_TEXT_MAX = 500;
const DATED_TEXT_SCANNED = 8_000;

export interface MemoryActionTurnContext {
  threadId: string;
  ordinalMap: Map<number, string>;
  actionsUsed: number;
  searchesUsed?: number;
}

export interface SearchHit {
  kind: "fact" | "archive" | "summary" | "task";
  date?: string;
  source: string;
  text: string;
  withheld?: boolean;
}

export type MemoryActionResult =
  | { ok: true; action: "forget" | "remember" | "reassert"; factId?: string; message: string }
  | { ok: true; action: "search"; results: SearchHit[] }
  | { ok: false; code: "not_in_view" | "stale_target" | "refused_human_fact" | "rejected_by_scan" | "cap_exceeded" | "duplicate" | "bad_date" | "nothing_to_search" | "needs_quote" | "switched_off" | "search_failed"; message: string };

export const SEARCH_FAILED: MemoryActionResult = {
  ok: false,
  code: "search_failed",
  message: "The search itself failed, so it is unknown whether this is in memory. Tell the user the search did not work, not that you do not have it.",
};

type WriteActionResult = Exclude<MemoryActionResult, { action: "search" }>;

export interface MemoryForgetInput {
  ordinal: number;
  expected_text: string;
  reason?: string;
}

export interface MemoryRememberInput {
  fact: string;
  replaces_ordinal?: number;
  expected_text?: string;
}

export interface MemorySearchInput { query?: string; scope?: "facts" | "archive" | "all"; when?: string; }

export interface MemorySearchRankedHit { id: string; score: number; }
export interface MemorySearchRanker {
  searchFacts(query: string, k: number): Promise<MemorySearchRankedHit[]>;
  searchArchive(query: string, k: number): Promise<MemorySearchRankedHit[]>;
}

export interface MemorySearchDates extends Pick<DatedSources, "endedTasks"> {
  timeZone?: () => string;
}

class RolledBack extends Error {}

export class MemoryActionPort {
  constructor(
    private readonly store: MemoryStore,
    private readonly gate: WriteGate,
    private readonly scanner: MemoryScanner,
    private readonly ranker?: MemorySearchRanker,
    private readonly dates: MemorySearchDates = {},
  ) {}

  get canSearch(): boolean { return this.ranker !== undefined; }

  forget(ctx: MemoryActionTurnContext, input: MemoryForgetInput): MemoryActionResult {
    return this.allOrNothing("stale_target", () => this.forgetInTransaction(ctx, input));
  }

  remember(ctx: MemoryActionTurnContext, input: MemoryRememberInput): MemoryActionResult {
    return this.allOrNothing("rejected_by_scan", () => this.rememberInTransaction(ctx, { ...input, fact: withoutSavedMark(input.fact) }));
  }

  refuseUnquoted(ctx: MemoryActionTurnContext, fact: string): MemoryActionResult {
    return this.allOrNothing("rejected_by_scan", () =>
      this.audit(ctx, "remember", fact, {
        ok: false,
        code: "needs_quote",
        message:
          "NOT saved. Outside text was read in this turn or the one before, so only the user's own words can be remembered now. " +
          "If their latest message states the fact, call this again with those exact words in `quote`. Otherwise ask them to say it in their own words.",
      }));
  }

  refuseSwitchedOff(ctx: MemoryActionTurnContext): MemoryActionResult {
    return this.allOrNothing("rejected_by_scan", () =>
      this.audit(ctx, "remember", "", {
        ok: false,
        code: "switched_off",
        message:
          "NOT saved. The user turned remembering facts off in Settings, so nothing is saved, also when they ask for it. Do not try again. " +
          "If they asked, say that remembering facts is off and that they can turn it on in Settings, on the Memory page. If they only mentioned it, just answer their message and say nothing about remembering.",
      }));
  }

  rehearse<T>(act: () => T): T {
    const seen: T[] = [];
    try {
      this.store.rawDb().transaction(() => {
        seen.push(act());
        throw new RolledBack();
      })();
    } catch (err) {
      if (!(err instanceof RolledBack)) throw err;
    }
    return seen[0]!;
  }

  private allOrNothing(codeOnError: "stale_target" | "rejected_by_scan", act: () => MemoryActionResult): MemoryActionResult {
    try {
      return this.store.rawDb().transaction(act)();
    } catch (err) {
      console.error("[memory-action-port] action rolled back:", err instanceof Error ? err.message : err);
      return { ok: false, code: codeOnError, message: "That memory action couldn't be completed." };
    }
  }

  private forgetInTransaction(ctx: MemoryActionTurnContext, input: MemoryForgetInput): MemoryActionResult {
    if (ctx.actionsUsed >= MEMORY_ACTIONS_MAX_PER_TURN) {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "cap_exceeded",
        message: "Memory action limit reached for this turn.",
      });
    }
    ctx.actionsUsed++;

    const factId = ctx.ordinalMap.get(input.ordinal);
    if (factId === undefined) {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "not_in_view",
        message: "That fact isn't in this turn's view — I can't target it here. Use the Memory window.",
      });
    }

    const row = this.store.readFactById(factId);
    if (row === null) {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "stale_target",
        message: "That fact no longer exists — it may already have been changed or removed.",
      });
    }

    if (!wasShownAs(row.fact, input.expected_text)) {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "stale_target",
        message: "That fact has changed since I last saw it — I won't forget it based on stale text.",
      });
    }

    if (row.authored_by === "human") {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "refused_human_fact",
        message: "That's a fact you pinned — only you can remove it, via the Memory window.",
      });
    }

    this.gate.forgetFactById(factId, { actor: "agent", authored_by: "machine" }, input.reason);

    if (this.store.readFactById(factId) !== null) {
      return this.audit(ctx, "forget", "", {
        ok: false,
        code: "stale_target",
        message: "That fact couldn't be forgotten — it may have changed.",
      });
    }

    return this.audit(ctx, "forget", "", {
      ok: true,
      action: "forget",
      factId,
      message: "Forgotten.",
    });
  }

  private rememberInTransaction(ctx: MemoryActionTurnContext, input: MemoryRememberInput): MemoryActionResult {
    if (ctx.actionsUsed >= MEMORY_ACTIONS_MAX_PER_TURN) {
      return this.audit(ctx, "remember", input.fact, {
        ok: false,
        code: "cap_exceeded",
        message: "Memory action limit reached for this turn.",
      });
    }
    ctx.actionsUsed++;

    if (normalizeFactText(input.fact) === "") {
      return this.audit(ctx, "remember", input.fact, {
        ok: false,
        code: "rejected_by_scan",
        message: "I can't remember an empty note.",
      });
    }

    const scan = this.scanner.scan({ content: input.fact, scope: "cross-thread", authored_by: "machine" });
    if (!scan.ok) {
      this.store.recordQuarantine({ target_id: crypto.randomUUID(), rule: scan.rule });
      return this.audit(ctx, "remember", input.fact, {
        ok: false,
        code: "rejected_by_scan",
        message: "I can't remember that — it was flagged by a safety check.",
      });
    }

    const norm = normalizeFactText(input.fact);
    const wasForgotten = this.store.isForgottenNormalizedText(norm, norm);
    const provenance = `thread:${ctx.threadId}`;

    const outcome = input.replaces_ordinal !== undefined
      ? this.rememberExplicitTarget(ctx, input, input.replaces_ordinal, provenance)
      : this.rememberNoTarget(input, norm, provenance);

    if (outcome.ok && wasForgotten) {
      this.store.clearForgottenByNormalizedText(norm, norm);
      return this.audit(ctx, "reassert", input.fact, { ...outcome, action: "reassert" });
    }
    return this.audit(ctx, "remember", input.fact, outcome);
  }

  private rememberExplicitTarget(
    ctx: MemoryActionTurnContext,
    input: MemoryRememberInput,
    ordinal: number,
    provenance: string,
  ): WriteActionResult {
    const factId = ctx.ordinalMap.get(ordinal);
    if (factId === undefined) {
      return { ok: false, code: "not_in_view", message: "That fact isn't in this turn's view — I can't target it here. Use the Memory window." };
    }

    const row = this.store.readFactById(factId);
    if (row === null) {
      return { ok: false, code: "stale_target", message: "That fact no longer exists — it may already have been changed or removed." };
    }

    if (!wasShownAs(row.fact, input.expected_text ?? "")) {
      return { ok: false, code: "stale_target", message: "That fact has changed since I last saw it — I won't replace it based on stale text." };
    }

    const fact = wasShownAs(row.fact, input.expected_text ?? "", [row.fact]) ? input.fact : withUnseenRest(input.fact, row.fact);
    if (fact === null) {
      return { ok: false, code: "stale_target", message: "I only saw the start of that long note. To correct it, repeat the shown text with its [cut here] mark, and the rest stays. To replace the whole note, forget it and remember the new text." };
    }
    const norm = normalizeFactText(fact);

    if (row.authored_by === "human") {
      if (norm === normalizeFactText(row.fact)) {
        return { ok: false, code: "duplicate", message: "I already have that noted." };
      }
      const applied = applyFactOp(this.store, { op: "new", fact, canonical: norm, topics: [], provenance }, "agent");
      return { ok: true, action: "remember", factId: applied.factId, message: "Remembered. Your pinned fact still stands." };
    }

    if (norm === normalizeFactText(row.fact)) {
      return { ok: false, code: "duplicate", message: "I already have that noted." };
    }
    const applied = applyFactOp(this.store, { op: "replace", fact, canonical: norm, topics: [], provenance, targetId: factId, expectedTargetText: row.fact }, "agent");
    return { ok: true, action: "remember", factId: applied.factId, message: "Remembered." };
  }

  private rememberNoTarget(input: MemoryRememberInput, norm: string, provenance: string): WriteActionResult {
    if (this.store.factExistsByDedupKey(norm)) {
      return { ok: false, code: "duplicate", message: "I already have that noted." };
    }
    const applied = applyFactOp(this.store, { op: "new", fact: input.fact, canonical: norm, topics: [], provenance }, "agent");
    return { ok: true, action: "remember", factId: applied.factId, message: "Remembered." };
  }

  async search(ctx: MemoryActionTurnContext, input: MemorySearchInput): Promise<MemoryActionResult> {
    if (this.ranker === undefined) return { ok: true, action: "search", results: [] };
    if ((ctx.searchesUsed ?? 0) >= MEMORY_SEARCH_MAX_PER_TURN) {
      return { ok: false, code: "cap_exceeded", message: "I've reached my search limit for this turn." };
    }
    ctx.searchesUsed = (ctx.searchesUsed ?? 0) + 1;

    try {
      const scope = input.scope ?? "all";
      const query = input.query ?? "";
      const timeZone = this.dates.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (input.when !== undefined) return this.searchDates(input.when, query, timeZone);
      const factRanked = (scope === "facts" || scope === "all") ? await this.ranker.searchFacts(query, SEARCH_RESULT_CAP) : [];
      const archiveRanked = (scope === "archive" || scope === "all") ? await this.ranker.searchArchive(query, SEARCH_RESULT_CAP) : [];

      type Cand = { kind: "fact" | "archive"; id: string; score: number };
      const cands: Cand[] = [
        ...factRanked.map((h) => ({ kind: "fact" as const, id: h.id, score: h.score })),
        ...archiveRanked.map((h) => ({ kind: "archive" as const, id: h.id, score: h.score })),
      ].sort((a, b) => (b.score - a.score) || (a.kind === b.kind ? 0 : a.kind === "fact" ? -1 : 1));

      const archiveById = new Map(
        this.store.readArchiveMessagesByIds(cands.filter((c) => c.kind === "archive").map((c) => c.id)).map((r) => [r.id, r]),
      );

      const months = savedMonths(this.store, timeZone);
      const results: SearchHit[] = [];
      for (const c of cands) {
        if (results.length >= SEARCH_RESULT_CAP) break;
        if (c.kind === "fact") {
          const row = this.store.readFactById(c.id);
          if (row === null) continue;
          if (!this.store.isFactLive(row, Date.now())) continue;
          results.push(this.toHit({ kind: "fact", source: `remembered fact, saved in ${months.get(c.id)}`, text: row.fact }));
        } else {
          if (this.store.isMessageQuarantined(c.id)) continue;
          const row = archiveById.get(c.id);
          if (row === undefined || row.tombstoned) continue;
          const sameThread = row.thread_id === ctx.threadId;
          const source =
            row.role === "user"
              ? (sameThread ? "you said earlier in this conversation" : "you said in a past conversation")
              : (sameThread ? "I said earlier in this conversation" : "I replied in a past conversation");
          results.push(this.toHit({ kind: "archive", date: localDate(row.created_at, timeZone), source, text: row.content }));
        }
      }
      return { ok: true, action: "search", results };
    } catch (err) {
      console.error("[memory-action-port] search threw (should not happen):", err instanceof Error ? err.message : err);
      return SEARCH_FAILED;
    }
  }

  private searchDates(when: string, query: string, timeZone: string): MemoryActionResult {
    const period = parsePeriod(when);
    if (period === undefined) return { ok: false, code: "bad_date", message: "`when` must be a real date in one of these forms: 2026-12-23, 2026-W52 or 2026-12." };
    const records = this.store.periodRecords;
    if (records === null) return { ok: true, action: "search", results: [] };
    const { endedTasks } = this.dates;
    return { ok: true, action: "search", results: searchPeriod(period, query, { records, timeZone, ...(endedTasks ? { endedTasks } : {}) }).map((h) => this.toDatedHit(h)) };
  }

  private toDatedHit(hit: SearchHit): SearchHit {
    const asSaid = this.toHit({ ...hit, text: hit.text.slice(0, DATED_TEXT_SCANNED) });
    return asSaid.withheld ? asSaid : this.toHit({ ...hit, text: capped(hit.text, DATED_TEXT_MAX) });
  }

  private toHit(hit: SearchHit): SearchHit {
    const scan = this.scanner.scan({ content: hit.text, scope: "cross-thread", authored_by: "machine" });
    if (!scan.ok) return { ...hit, text: "[withheld — flagged by a safety check]", withheld: true };
    return hit;
  }

  private audit(
    ctx: MemoryActionTurnContext,
    action: "forget" | "remember" | "reassert",
    factText: string,
    result: MemoryActionResult,
  ): MemoryActionResult {
    this.store.recordMemoryActionEvent({
      thread_id: ctx.threadId,
      action,
      outcome: result.ok ? "applied" : `refused-${result.code}`,
      fact_text: action === "forget" && result.ok ? REDACTION_MARKER : factText,
      actor: "agent",
    });
    return result;
  }
}

function wasShownAs(fact: string, expected: string, ways = [fact, cutFact(fact)]): boolean {
  const shown = ways.map(normalizeFactText);
  const text = expected.replace(/^\s*\d+\.\s+/, "");
  return [text, withoutSavedMark(text)].some((t) => shown.includes(normalizeFactText(t)));
}
