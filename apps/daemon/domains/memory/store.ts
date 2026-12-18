import { type Database, openDb } from "@agentic/kernel";
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA_DDL, REDACTION_MARKER } from "./schema.js";
import type { SessionMessage, TailMeta } from "./memory-provider.js";
import type { DistilledFact } from "./memory-provider.js";
import { normalizeFactText, dedupConnectorKey } from "./normalize-fact-text.js";

export interface MemoryStoreOptions {
  /** Directory for the SQLite file + the threads/ JSONL mirror. */
  dataDir: string;
}

/** Named build-time constants (spec §9 — dogfood scale). */
export const CANDIDATE_TOP_K = 10;
/**
 * v2-09/2d: at single-user (dogfood) scale the corpus is a handful of rows, so the
 * candidate pool is the WHOLE corpus below ALL_FACTS_CAP (spec §3.4 D-V4b, "full corpus,
 * never reduced"). fetchCandidates returns ALL facts below the cap; above it, BM25-only.
 * As of hybrid-retrieval 2d (chunk-04) the DISTILLER calls fetchCandidatesRanked: below-cap
 * is unchanged; ABOVE the cap the hybrid ranker (BM25 ∪ embedding-cosine, RRF-fused)
 * REPLACES BM25-only — closing the cross-language miss (Ukrainian tail vs English canonical).
 * The BM25-only above-cap branch in fetchCandidates is retained as the no-ranker fallback.
 */
export const ALL_FACTS_CAP = 50;
export const APPEND_LIST_CAP = 8;

/** Input to insert one fact + its derived FTS/topic rows (v2-02). `canonical` and
 * `topics` are SUPPLIED by the caller (v2-03 distiller) — the store stores+matches,
 * never computes them. */
export interface InsertFactInput {
  fact: string;            // user-language display text
  canonical: string;       // LLM-normalized match key (→ fact_fts)
  provenance: string;
  scope: "thread-local" | "cross-thread" | "global";
  expiry: number | null;
  confidence: number;
  authored_by: "human" | "machine";
  topics: string[];
}

export interface UpdateFactInput {
  fact: string;
  canonical: string;
  confidence: number;
  topics: string[];
  /** memory-fix-pass D4: when set, a REPLACE re-stamps provenance to the replacing thread.
   *  Omitted ⇒ provenance is left UNCHANGED (protects existing callers + keeps editFactById's
   *  provenance-immutability contract separate — see ADR-0012 §4, the owner's option A: the
   *  replaced_facts audit trail records prior TEXT only, never a provenance chain). */
  provenance?: string;
}

export interface ReplacedFactRow {
  replaced_text: string;
  actor: string | null;
  reason: string | null;
  created_at: number;
}

export interface FactCandidate {
  id: string;        // the stable distilled_facts.id
  fact: string;      // user-language display text (from distilled_facts)
  topics: string[];  // the fact's tags (from fact_topics)
}

// hybrid-retrieval chunk-04 (spec §3.5 D5a — Approach A1): the ranker-injection seam. This is
// STRUCTURAL (no import of the concrete ranker) so store.ts never imports the embedding module
// — the store keeps "stores+matches, never computes" (see fetchCandidatesRanked below).
export interface RankedCandidateHit { id: string; score: number; }
export interface FactCandidateRanker {
  /** Async because the cosine leg embeds the query. Returns the fused top-k fact ids. */
  searchFacts(query: string, k: number): Promise<RankedCandidateHit[]>;
}

export interface ThreadDistillState {
  marker: number;
  distilled_through: number;
  distilled_through_turn: number;
}

/** Minimal input to record a quarantine marker (MF-03 5d). */
export interface QuarantineMarkerInput {
  target_id: string;
  rule: string;
}

/** Minimal input to record a forgotten fact (chunk 04 — ADR-0015 decision 2). */
export interface ForgottenFactInput {
  raw_text: string;
  /** hybrid-retrieval R2: the fact's fact_fts.canonical (English match-key) at forget time.
   *  Omitted/undefined → stored NULL (legacy / no canonical known → display-only match). */
  canonical?: string | null;
  provenance: string | null;
  actor: string;
  reason?: string;
  authored_by: "human" | "machine";
}

/** Row returned by readForgottenFacts — the suppression layer's read surface. */
export interface ForgottenFactRow {
  normalized_text: string;
  raw_text: string;
  provenance: string | null;
}

/** Input to record one memory_action_events row (2c chunk-01, spec §3.9 D9a). */
export interface MemoryActionEventInput {
  thread_id: string;
  action: "forget" | "remember" | "reassert";
  outcome: string;      // "applied" | `refused-${code}`
  fact_text: string;    // raw fact text (forgotten / remembered / attempted)
  actor: string;        // "agent"
}

/** Row returned by readMemoryActionEvents. */
export interface MemoryActionEventRow {
  action: string;
  outcome: string;
  fact_text: string;
  actor: string;
  created_at: number;
}

interface TailRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  tombstoned: number;
  correction: string | null;
}

export interface DistilledFactRow {
  /** Stable uuid for this fact row — used by forgetFactById (v2-06 C-fix). */
  id: string;
  fact: string;
  provenance: string;
  scope: string;
  expiry: number | null;
  confidence: number;
  authored_by: string;
}

export interface DistillationEventRow {
  facts_produced: number;
  trigger: string;
  distiller_version: string;
  created_at: number;
}

export interface MessageForDistillRow {
  id: string;
  role: string;
  content: string;
}

/**
 * Returns true if `s` is UUID-shaped (the format used for messages.id).
 * Used by WriteGate and MemoryStore to enforce the seam invariant:
 * forgetFact / tombstoneFact must never receive a messages.id — callers
 * must use forget() to tombstone+scrub a message (the two operations must
 * always travel together).
 */
export function isMessageId(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/**
 * Returns true if `s` is UUID-shaped — the validation gate for client-minted
 * thread-id adoption (CM-01, spec §3.3). A non-UUID-shaped thread_id is NOT
 * adopted (gotcha #9 discipline: no garbage durable keys). Same regex as
 * isMessageId; named distinctly so the thread-adoption intent is explicit and
 * not coupled to the messages.id seam invariant.
 */
export function isUuidShaped(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/**
 * Turn arbitrary caller text into a safe FTS5 MATCH expression: lowercase, strip
 * everything but word chars + spaces, drop empties, quote each token, OR-join.
 * "deployment: the (script)?" → '"deployment" OR "the" OR "script"'. Returns ""
 * when no usable token survives (caller treats "" as "no candidates").
 */
export function toFtsOrQuery(raw: string): string {
  const tokens = raw.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" OR ");
}

export class MemoryStore {
  private readonly db: Database;
  private readonly threadsDir: string;
  /** hybrid-retrieval chunk-03: fired AFTER commit at every embeddable write site (append/
   *  insert/update/edit/append-to-fact). The store never computes embeddings itself
   *  ("stores+matches, never computes", :26-28) — this is purely a notification hook; the
   *  embedding drain (owned by the embedding module) is the sole subscriber. */
  private writeObserver?: () => void;
  /** hybrid-retrieval chunk-04 (spec §3.5 D5a): the injected hybrid ranker. Mirrors
   *  writeObserver — the store delegates COMPUTATION to the ranker, never owns it. */
  private factRanker: FactCandidateRanker | null = null;
  /** hybrid-retrieval chunk-04 handoff (b): per-store, per-table throttle so the mixed-model
   *  exclusion warn fires at most once per store per table (the ranker reads vectors on
   *  every call — un-throttled would spam). */
  private mixedModelWarned = new Set<string>();

  constructor(opts: MemoryStoreOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.threadsDir = join(opts.dataDir, "threads");
    mkdirSync(this.threadsDir, { recursive: true });
    this.db = openDb(join(opts.dataDir, "memory.sqlite"));
    this.db.exec(SCHEMA_DDL);
    this.ensureForgottenFactsCanonicalColumn(); // hybrid-retrieval R2 [grill #5]: always-run guarded add for existing stores
  }

  /** Subscribe to the write-observer hook (hybrid-retrieval chunk-03). Exactly one
   *  subscriber in practice (the daemon's EmbeddingDrain, wired in Task 5) — a later call
   *  replaces the earlier one, matching the single-drain-per-store production shape. */
  setWriteObserver(fn: () => void): void {
    this.writeObserver = fn;
  }

  /** hybrid-retrieval chunk-04 (spec §3.5 D5a): inject the hybrid ranker (embedding module).
   *  The store keeps "stores+matches, never computes" (:26-28) — it delegates the cosine
   *  computation to the ranker, which owns the EmbeddingProvider. Mirrors setWriteObserver. */
  setFactRanker(ranker: FactCandidateRanker | null): void { this.factRanker = ranker; }

  /** Fire the write-observer, if any. Called AFTER a write tx commits — NEVER from inside
   *  one (bun:sqlite forbids tx nesting; the drain's own debounce lives on the subscriber
   *  side, not here). */
  private notifyWrite(): void {
    this.writeObserver?.();
  }

  /**
   * Mint a new durable thread. `adoptId` (CM-01, spec §3.3): when the overlay
   * supplied a client-minted, UUID-shaped, unknown thread_id, the caller passes
   * it here so the new thread is created WITH that id (the daemon "adopts" it).
   * Absent ⇒ the daemon mints a fresh UUID (MF-01 degenerate path, unchanged).
   * This is still the ONE thread-write path — no second INSERT.
   * The caller (ThreadLifecycle) is responsible for the UUID-shape + uniqueness
   * check (isUuidShaped + !threadExists) BEFORE adopting; this method trusts it.
   */
  createThread(title?: string, adoptId?: string): string {
    const id = adoptId ?? crypto.randomUUID();
    const now = Date.now();
    this.db
      .query(
        "INSERT INTO threads (thread_id, created_at, last_active_at, status, title) VALUES (?, ?, ?, 'active', ?)",
      )
      .run(id, now, now, title ?? null);
    this.mirror(id, { event: "thread_created", thread_id: id, created_at: now });
    return id;
  }

  threadExists(threadId: string): boolean {
    const row = this.db.query("SELECT 1 FROM threads WHERE thread_id = ?").get(threadId);
    return row !== null;
  }

  appendMessages(threadId: string, messages: SessionMessage[], sessionId: string): string[] {
    const now = Date.now();
    const base = this.nextTurnIndex(threadId);
    const ids: string[] = [];
    const insert = this.db.query(
      "INSERT INTO messages (id, thread_id, turn_index, role, content, created_at, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    // hybrid-retrieval chunk-03 (spec §3.3 D3b): message_fts is written SYNCHRONOUSLY in
    // the same tx (cheap, no I/O — mirrors writeFactDerived); the embedding leg is async
    // (kicked via notifyWrite() below, after commit).
    const insertFts = this.db.query("INSERT INTO message_fts (message_id, content) VALUES (?, ?)");
    const tx = this.db.transaction(() => {
      messages.forEach((m, i) => {
        const id = crypto.randomUUID();
        insert.run(id, threadId, base + i, m.role, m.content, now, sessionId);
        insertFts.run(id, m.content);
        ids.push(id);
        this.mirror(threadId, { event: "message", id, turn_index: base + i, role: m.role, content: m.content, session_id: sessionId, created_at: now });
      });
      this.db.query("UPDATE threads SET last_active_at = ? WHERE thread_id = ?").run(now, threadId);
      // v2-02: bump the per-thread mutation marker atomically with the message insert
      // (NOT tied to last_active_at — the marker tracks ALL mutations: append/edit/forget)
      // v2-03: also carries distilled_through_turn in the INSERT (sentinel -1 = never distilled yet).
      // ON CONFLICT: only bump marker — never modify distilled_through_turn (only
      // advanceDistilledThroughTurn writes it).
      this.db.query(
        `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 1, 0, -1)
         ON CONFLICT(thread_id) DO UPDATE SET marker = marker + 1`,
      ).run(threadId);
    });
    tx();
    // hybrid-retrieval chunk-03: notify AFTER commit, never from inside the tx above —
    // the drain's debounce lives on the subscriber side (Task 5's EmbeddingDrain.kick()).
    this.notifyWrite();
    return ids;
  }

  /** Tombstone-honoring within-thread tail (REDACT): tombstone ⇒ marker; correction ⇒ replacement.
   * MF-03 5e: "latest HUMAN correction wins, else latest correction" — a machine correction
   * can never silently clobber a human's edited content.
   *
   * IMPORTANT — this COALESCE is NOT a second line of defense for role='user' rows.
   * When no human correction row exists, it falls through to "latest any correction",
   * so any machine correction that reached the mutations table WOULD surface.
   * The 5e guarantee for role='user' entries rests entirely on WriteGate.edit/forget
   * being the SOLE mutations writer and its isHumanAuthored() check refusing machine
   * writes. Any future code adding a second mutations writer MUST replicate that check
   * or it silently reopens the 5e hole. Ref: MF-03 §5e, ADR-0012 decision 5e. */
  readThreadTail(threadId: string, limit: number): SessionMessage[] {
    const rows = this.db
      .query(
        `SELECT m.id AS id, m.role AS role, m.content AS content,
                MAX(CASE WHEN x.kind = 'tombstone' THEN 1 ELSE 0 END) AS tombstoned,
                COALESCE(
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                     ORDER BY created_at DESC LIMIT 1),
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction'
                     ORDER BY created_at DESC LIMIT 1)
                ) AS correction
         FROM messages m
         LEFT JOIN mutations x ON x.target_message_id = m.id
         WHERE m.thread_id = ?
         GROUP BY m.id
         ORDER BY m.turn_index DESC
         LIMIT ?`,
      )
      .all(threadId, limit) as TailRow[];
    return rows.reverse().map((r) => ({ role: r.role, content: r.tombstoned ? REDACTION_MARKER : (r.correction ?? r.content) }));
  }

  /** Id, session and time of each message readThreadTail returns, in the same order. */
  readThreadTailMeta(threadId: string, limit: number): TailMeta[] {
    const sql = "SELECT id, session_id AS sessionId, created_at AS createdAt FROM messages WHERE thread_id = ? ORDER BY turn_index DESC LIMIT ?";
    return (this.db.query(sql).all(threadId, limit) as TailMeta[]).reverse();
  }

  // ---- MF-02: distilled_facts + distillation_events SQL methods ----

  /** INSERT each DistilledFact into distilled_facts with derived_at = now. */
  insertDistilledFacts(facts: DistilledFact[], distillerVersion: string): void {
    const insert = this.db.query(
      "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const tx = this.db.transaction(() => {
      for (const f of facts) {
        insert.run(crypto.randomUUID(), f.fact, f.provenance, f.scope, f.expiry ?? null, f.confidence, f.authored_by, Date.now(), distillerVersion);
      }
    });
    tx();
  }

  /**
   * SELECT all distilled_facts ordered by derived_at DESC, limited to `limit` rows.
   *
   * v2-04: provider-agnostic read-side suppression REMOVED (Ruling 1-b).
   * Under durable-delete + no-re-derivation, forgotten facts are gone from the table —
   * the per-dismiss forgotten_facts suppression defended a resurrection that can no longer happen.
   * Returns rows directly.
   */
  readDistilledFacts(limit: number): DistilledFactRow[] {
    const rows = this.db
      .query("SELECT id, fact, provenance, scope, expiry, confidence, authored_by FROM distilled_facts ORDER BY derived_at DESC LIMIT ?")
      .all(limit) as DistilledFactRow[];
    return rows;
  }

  // ---- forgotten_facts primitives (2c chunk-01: LIVE again — spec §3.6) ----
  //
  // LIVE writer: MemoryActionPort.forget (D6a) records a row on every applied tool-forget.
  // LIVE reader: distiller-registration.ts's D6b per-dismiss delta-apply consult (suppresses
  //   re-derivation of a tool-forgotten fact) + smart-distiller-provider.ts's soft prompt
  //   nudge (the D6c soft layer). LIVE clears: WriteGate.editFact's human un-forget leg
  //   (D6c) and MemoryActionPort.remember's prompted re-assertion leg (D6e).
  //
  // v2-04 (Ruling 1-b) had retired this block as dormant — durable-delete + no-re-derivation
  // meant a forgotten fact stayed gone on a NORMAL dismiss with no writer here. 2c reopened
  // the seam: a tool-forget followed by a dismiss can RE-DERIVE the fact from the
  // conversation ABOUT forgetting it (the D6 loophole, spec §3.6) — these primitives are
  // the fix. Do not re-retire this block without re-checking spec §3.6.
  //
  // 2c-01 review FIX 1: the match below is INTENTIONALLY relaxed — every read/clear method
  // matches on EITHER the strict normalized key OR the connector-word key (dedupConnectorKey),
  // the SAME symmetric key `factExistsByDedupKey` uses for the dedup that runs one line after
  // a d5 consult. A strict-only match here was weaker than the dedup it feeds: a re-derivation
  // that drops a connector word ("favorite color is blue" → "favorite color blue") would fail
  // the strict consult, and once the row is durably deleted the dedup has nothing left to
  // match either — the forgotten fact would silently re-enter one dismiss later.
  //
  // hybrid-retrieval R2: the display axis above is byte-carried unchanged; each of the three
  // helpers below ALSO gained an optional, additive CANONICAL axis (op.canonical vs the
  // forgotten row's stored fact_fts.canonical, captured at forget time) — closing the
  // cross-language slip (UK display / EN canonical) the display-only match left open.

  /**
   * Record a durable fact-forget entry in `forgotten_facts`.
   * Keyed on `normalizeFactText(raw_text)` (the STRICT column) — reads relax the match at
   * query time (see FIX 1 note above); the stored column itself is unchanged.
   * The provenance is stored as-forgotten for audit/display.
   */
  recordForgottenFact(e: ForgottenFactInput): void {
    const normalized = normalizeFactText(e.raw_text);
    this.db
      .query(
        "INSERT INTO forgotten_facts (id, normalized_text, raw_text, canonical, provenance, actor, reason, authored_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        crypto.randomUUID(),
        normalized,
        e.raw_text,
        e.canonical ?? null,
        e.provenance ?? null,
        e.actor,
        e.reason ?? null,
        e.authored_by,
        Date.now(),
      );
  }

  /**
   * Read forgotten facts. Returns normalized_text (the strict match key), raw_text (the
   * D6c soft-nudge display text), provenance. `limit`, when given, bounds the result to the
   * most-recent `limit` rows (2c-01 review FIX 3 — the smart-distiller's soft nudge joins
   * `raw_text` into every distill prompt; unbounded would grow the prompt monotonically as
   * the corpus of forgotten facts grows). Omitted ⇒ unbounded (unchanged default behavior).
   * Ties (rows landing in the same millisecond — `recordForgottenFact` stamps `Date.now()`,
   * and a fast loop-insert routinely collides) break on `rowid DESC` (hybrid-retrieval
   * chunk-01 R3 — the D6c flake root; a monotonic secondary so "most-recent `limit`" is
   * actually the most-recently-INSERTED rows, not an arbitrary same-key scan order).
   */
  readForgottenFacts(limit?: number): ForgottenFactRow[] {
    if (limit === undefined) {
      return this.db
        .query("SELECT normalized_text, raw_text, provenance FROM forgotten_facts")
        .all() as ForgottenFactRow[];
    }
    return this.db
      .query("SELECT normalized_text, raw_text, provenance FROM forgotten_facts ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(limit) as ForgottenFactRow[];
  }

  /**
   * Returns true if ANY forgotten_facts row matches `text` on EITHER the strict normalized
   * key OR the RELAXED connector-word key (FIX 1 — see block note above), OR (hybrid-retrieval
   * R2) the optional `canonical` matches the row's stored canonical on the same relaxed-key
   * shape. `text` may be raw or already-normalized (dedupConnectorKey re-normalizes
   * internally either way). The canonical clause is skipped when `canonical` is omitted or
   * the row's canonical is NULL/empty (legacy row → display-only, no fabrication).
   */
  isForgottenNormalizedText(text: string, canonical?: string): boolean {
    const norm = normalizeFactText(text);
    if (norm === "") return false;
    const conn = dedupConnectorKey(text);
    const canonNorm = canonical ? normalizeFactText(canonical) : "";
    const canonConn = canonical ? dedupConnectorKey(canonical) : "";
    const rows = this.db
      .query("SELECT normalized_text, canonical FROM forgotten_facts")
      .all() as { normalized_text: string; canonical: string | null }[];
    return rows.some((r) => {
      // display axis (byte-carried from 2c chunk-01 FIX 1)
      if (r.normalized_text === norm || dedupConnectorKey(r.normalized_text) === conn) return true;
      // canonical axis (hybrid-retrieval R2): only when BOTH sides carry a canonical.
      // Legacy NULL-canonical rows fall through to display-only (honest — no backfill).
      if (r.canonical !== null && r.canonical !== "" && canonNorm !== "") {
        if (normalizeFactText(r.canonical) === canonNorm || dedupConnectorKey(r.canonical) === canonConn) return true;
      }
      return false;
    });
  }

  /**
   * Remove all forgotten_facts rows matching `text` on EITHER the strict normalized key OR
   * the RELAXED connector-word key (FIX 1 — see block note above), OR (hybrid-retrieval R2)
   * the optional `canonical` axis. Returns the number of rows deleted.
   */
  clearForgottenByNormalizedText(text: string, canonical?: string): number {
    const norm = normalizeFactText(text);
    const conn = dedupConnectorKey(text);
    const canonNorm = canonical ? normalizeFactText(canonical) : "";
    const canonConn = canonical ? dedupConnectorKey(canonical) : "";
    const rows = this.db
      .query("SELECT id, normalized_text, canonical FROM forgotten_facts")
      .all() as { id: string; normalized_text: string; canonical: string | null }[];
    const toDelete = rows.filter((r) => {
      if (r.normalized_text === norm || dedupConnectorKey(r.normalized_text) === conn) return true;
      if (r.canonical !== null && r.canonical !== "" && canonNorm !== "") {
        if (normalizeFactText(r.canonical) === canonNorm || dedupConnectorKey(r.canonical) === canonConn) return true;
      }
      return false;
    });
    if (toDelete.length === 0) return 0;
    const del = this.db.query("DELETE FROM forgotten_facts WHERE id = ?");
    for (const r of toDelete) del.run(r.id);
    return toDelete.length;
  }

  /**
   * Durable-delete of machine-authored distilled_facts whose provenance OR normalized fact text
   * matches the given arguments (AND authored_by != 'human' — 5e guard).
   *
   * Calls deleteFactById (which fires the AFTER DELETE trigger cleaning fact_fts + fact_topics)
   * for each matching row, all in one db.transaction. Returns the count deleted.
   *
   * Both provenance match and text match are checked so a re-derived fact with a
   * DIFFERENT provenance shape (unstable across re-projections) is still caught by text.
   * 5e guard: authored_by != 'human' — never deletes a human-authored row.
   */
  deleteMachineFactsByForget(provenance: string, normalizedText: string): number {
    const tx = this.db.transaction((): number => {
      const candidates = this.db
        .query("SELECT id, fact, provenance FROM distilled_facts WHERE authored_by != 'human'")
        .all() as { id: string; fact: string; provenance: string }[];

      const toDelete = candidates.filter(
        (c) => c.provenance === provenance || normalizeFactText(c.fact) === normalizedText,
      );

      if (toDelete.length === 0) return 0;

      // deleteFactById fires the AFTER DELETE trigger for each row (cleans fact_fts + fact_topics)
      for (const row of toDelete) {
        this.deleteFactById(row.id);
      }
      return toDelete.length;
    });
    return tx();
  }

  /**
   * Returns true if ANY human-authored distilled_fact matches `text` on EITHER the strict
   * normalized key OR the RELAXED connector-word key (2c chunk-01 review FIX 1 — this is the
   * D6b precedence guard: human ▷ un-forget ▷ forget-record ▷ machine re-derivation. A
   * strict-only match here let a connector-word rephrase of a HUMAN fact go undetected,
   * wrongly letting the forgotten-record suppression fire over a human's pinned fact), OR
   * (hybrid-retrieval R2) the optional `canonical` matches the human fact's fact_fts.canonical
   * (LEFT JOINed — a human fact predating v2-02 may have no fact_fts row).
   */
  hasHumanFactWithNormalizedText(text: string, canonical?: string): boolean {
    const norm = normalizeFactText(text);
    const conn = dedupConnectorKey(text);
    const canonNorm = canonical ? normalizeFactText(canonical) : "";
    const canonConn = canonical ? dedupConnectorKey(canonical) : "";
    const rows = this.db
      .query(
        `SELECT d.fact AS fact, f.canonical AS canonical
           FROM distilled_facts d
           LEFT JOIN fact_fts f ON f.fact_id = d.id
          WHERE d.authored_by = 'human'`,
      )
      .all() as { fact: string; canonical: string | null }[];
    return rows.some((r) => {
      if (normalizeFactText(r.fact) === norm || dedupConnectorKey(r.fact) === conn) return true;
      if (r.canonical !== null && r.canonical !== "" && canonNorm !== "") {
        if (normalizeFactText(r.canonical) === canonNorm || dedupConnectorKey(r.canonical) === canonConn) return true;
      }
      return false;
    });
  }

  /**
   * Given a provenance string, return the set of origin thread ids.
   * MINOR-1 helper (D-D): resolves comma-joined message-id provenances in code
   * rather than via the m.id = df.provenance SQL join that fails for multi-source provenance.
   *   - "thread:<id>"       → [id]
   *   - "msgId1,msgId2,…"  → look up thread_id for each isMessageId component, dedupe
   */
  originThreadsForProvenance(provenance: string): string[] {
    if (provenance.startsWith("thread:")) {
      return [provenance.slice("thread:".length)];
    }
    const components = provenance
      .split(",")
      .map((p) => p.trim())
      .filter((p) => isMessageId(p));
    if (components.length === 0) return [];
    const seen = new Set<string>();
    for (const msgId of components) {
      const row = this.db
        .query("SELECT thread_id FROM messages WHERE id = ?")
        .get(msgId) as { thread_id: string } | null;
      if (row) seen.add(row.thread_id);
    }
    return Array.from(seen);
  }

  /**
   * MF-04 (5f, spec §3.3; ADR-0012 decision 5f). Scope-filtered projection read —
   * the thread-isolation enforcement point. A fact is injectable into `forThreadId` iff:
   *   scope IN ('cross-thread','global')                              -- shared facts cross
   *   OR (scope = 'thread-local' AND originThread(fact) = forThreadId) -- private stays home
   *
   * MINOR-1 (D-D, chunk 04): origin-thread is now resolved IN CODE via
   * `originThreadsForProvenance`, handling comma-joined multi-source provenances
   * that the old `m.id = df.provenance` JOIN could not match.
   * The `thread:<id>` shape is handled uniformly via the same helper.
   *
   * Two-phase: SELECT candidates with expiry filter + ordering (preserving D6 ordering and
   * existing LIMIT semantics), then filter thread-local rows in code. LIMIT is applied AFTER
   * in-code filter so the returned slice is full.
   *
   * NULL/unknown scope defaults to cross-thread (the v0 reality; never throws).
   * `readDistilledFacts` (all-rows) is intentionally kept for swap-proof / non-injection callers.
   */
  readDistilledFactsForThread(forThreadId: string, limit: number): DistilledFactRow[] {
    // Phase 1: fetch all non-expired candidates (no thread-local filtering in SQL).
    // The large fetch is acceptable: the projection is bounded (chunk 02 RETRIEVE_SLICE_N).
    // We over-fetch and apply in-code filter, then re-apply limit.
    const now = Date.now();
    const candidates = this.db
      .query(
        `SELECT df.id AS id, df.fact AS fact, df.provenance AS provenance, df.scope AS scope,
                df.expiry AS expiry, df.confidence AS confidence, df.authored_by AS authored_by
         FROM distilled_facts df
         WHERE (df.expiry IS NULL OR df.expiry > ?)
         ORDER BY (df.authored_by = 'human') DESC, df.derived_at DESC, df.rowid ASC`,
      )
      .all(now) as DistilledFactRow[];

    // Phase 2: in-code thread-local filter (MINOR-1), via the shared predicate
    // (memory-fix-pass: kills the drift between this and MemoryActionPort.search's fact-leg).
    // v2-04: forgotten suppression REMOVED (Ruling 1-b) — durable-delete makes it dead.
    const filtered: DistilledFactRow[] = [];
    for (const row of candidates) {
      if (this.isFactVisibleToThread(row, forThreadId, now)) filtered.push(row);
      if (filtered.length >= limit) break;
    }

    return filtered;
  }

  /** Shared fact-visibility predicate (5f + expiry) — ONE rule for readDistilledFactsForThread AND
   *  MemoryActionPort.search (memory-fix-pass; kills the drift the chunk-05 reviewer flagged).
   *  Visible iff not expired AND (scope cross-thread/global/unknown OR thread-local with an origin
   *  thread == threadId). Behavior-identical to both prior inline copies. */
  isFactVisibleToThread(row: DistilledFactRow, threadId: string, now: number): boolean {
    if (row.expiry !== null && row.expiry <= now) return false;
    const scope = row.scope ?? "cross-thread";
    if (scope === "thread-local") {
      return this.originThreadsForProvenance(row.provenance ?? "").includes(threadId);
    }
    return true;
  }

  /**
   * v2-08 refined-B dedup (bus q#013): true iff ANY existing fact matches `text` on
   * EITHER the normalized key (symmetric base — fact_fts.canonical is stored VERBATIM
   * by writeFactDerived, so we normalizeFactText the STORED side too) OR the connector
   * key (closed function-word strip; collapses "is blue"/"blue", never negations). The
   * connector clause subsumes the base; both kept explicit for legibility. Scans the
   * bounded fact corpus (dogfood scale). READ-ONLY: callers use it to SUPPRESS a new
   * insert only — it never mutates a row (STABILITY untouched by construction).
   *
   * chunk-05 (D1): the above normalized/connector check now runs against TWO axes per
   * stored fact — the canonical (distiller's English match-key) AND the display text
   * (user-language fact text) — so a cross-write-path dup (tool canonical vs distiller
   * canonical) still collapses. See the inline comment below for the axis rationale.
   */
  factExistsByDedupKey(text: string): boolean {
    const norm = normalizeFactText(text);
    if (norm === "") return false;
    const conn = dedupConnectorKey(text);
    // TWO match axes per stored fact (chunk-05, spec §3.5 d6):
    //   - canonical (f.canonical): the distiller's LOWERCASED-ENGLISH match key
    //     (smart-distiller-provider.ts) — load-bearing for cross-LANGUAGE
    //     distiller-vs-distiller dedup ("чай"/"tea" both → "user likes tea").
    //   - display  (d.fact): the USER-LANGUAGE fact text — the ONE representation
    //     BOTH write paths produce identically via normalizeFactText. The tool path
    //     (MemoryActionPort.remember) has no LLM and stores a user-language canonical;
    //     without the display axis, a tool fact and a distiller fact for the SAME
    //     statement (English canonical) never match → dup spam (demo defect D1).
    // A fact is a dup if EITHER axis matches. Bounded corpus (dogfood scale).
    const rows = this.db
      .query(
        `SELECT f.canonical AS canonical, d.fact AS display
           FROM distilled_facts d
           LEFT JOIN fact_fts f ON f.fact_id = d.id`,
      )
      .all() as { canonical: string | null; display: string }[];
    return rows.some((r) => {
      for (const key of [r.canonical, r.display]) {
        if (key === null || key === "") continue;
        if (normalizeFactText(key) === norm || dedupConnectorKey(key) === conn) return true;
      }
      return false;
    });
  }

  /** Returns true if a tombstone mutation exists for the given messageId. */
  isMessageTombstoned(messageId: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone'")
      .get(messageId);
    return row !== null;
  }

  /**
   * Append a fact-level tombstone to the mutations table (MF-05 T1.2, projection-tombstone).
   * target_message_id accepts TEXT — message UUIDs AND thread-level provenance strings
   * ("thread:<uuid>") are both valid. This is a strict superset of isMessageTombstoned.
   *
   * 5e guard: a machine-authored tombstone is refused if the targeted distilled fact
   * is `authored_by:'human'`. Returns false if the operation was refused.
   *
   * NOTE: `mutations.target_message_id` has a REFERENCES messages(id) FK in the DDL.
   * Thread-level provenance ("thread:<uuid>") is NOT a messages.id — SQLite's FK
   * enforcement is OFF by default (PRAGMA foreign_keys = OFF), so this write succeeds
   * without a schema migration. The FK is advisory in v0; this is the accepted trade-off
   * per the projection-tombstone design (plan §62-71).
   */
  tombstoneFact(provenance: string, ctx: { actor: string; authored_by: "human" | "machine" }, reason?: string): boolean {
    // Seam invariant: tombstoneFact is for distilled-fact provenances ONLY.
    // If the caller passes a UUID-shaped string (a messages.id), they must use
    // WriteGate.forget() instead — forget() performs BOTH the tombstone AND the
    // content hard-scrub atomically. Accepting a UUID here would write a tombstone
    // row keyed on a real messages.id WITHOUT scrubbing messages.content → the view
    // says "forgotten" but plaintext remains on disk (security invariant breach).
    if (isMessageId(provenance)) {
      throw new Error(
        `[MemoryStore] tombstoneFact received a UUID-shaped provenance ("${provenance}"). ` +
        `Use forget() to tombstone+scrub a message; forgetFact is for distilled-fact provenances only (e.g. "thread:<uuid>").`,
      );
    }
    // 5e guard: refuse machine-tombstone of a human-authored distilled fact
    if (ctx.authored_by === "machine") {
      const factRow = this.db
        .query("SELECT authored_by FROM distilled_facts WHERE provenance = ? AND authored_by = 'human' LIMIT 1")
        .get(provenance) as { authored_by: string } | null;
      if (factRow !== null) {
        return false; // refused — human-authored fact survives machine tombstone
      }
    }
    this.db
      .query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      )
      .run(crypto.randomUUID(), provenance, ctx.actor, reason ?? null, ctx.authored_by, Date.now());
    return true;
  }

  /**
   * Returns true if a tombstone mutation exists for the given provenance string.
   * Generalizes isMessageTombstoned: message-id UUIDs are a subset.
   * Thread-level provenance ("thread:<uuid>") is also checked here (MF-05 T1.2).
   */
  isFactTombstoned(provenance: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone'")
      .get(provenance);
    return row !== null;
  }

  // ---- MF-03: quarantine markers (5d mechanism — distiller skip-filter) ----

  /** Record a minimal quarantine marker so the distiller can skip a flagged message
   *  at distill time (a later thread-dismiss). The marker is the MECHANISM the
   *  skip-filter needs for cross-time durability — not an MF-05 audit feed (Q2-minimal).
   *  INSERT OR IGNORE makes repeat quarantines idempotent: the UNIQUE(target_id) constraint
   *  in the DDL means a second scan of the same message/provenance is silently dropped,
   *  preventing unbounded row growth on repeated dismiss cycles. */
  recordQuarantine(e: QuarantineMarkerInput): void {
    this.db
      .query("INSERT OR IGNORE INTO quarantine_markers (id, target_id, rule, created_at) VALUES (?, ?, ?, ?)")
      .run(crypto.randomUUID(), e.target_id, e.rule, Date.now());
  }

  /** Returns true if a quarantine marker exists for the given messageId.
   *  Used by the distiller to skip quarantined messages, exactly as tombstoned ones are skipped. */
  isMessageQuarantined(messageId: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM quarantine_markers WHERE target_id = ? LIMIT 1")
      .get(messageId);
    return row !== null;
  }

  /** Returns all quarantine markers ordered by created_at ASC.
   *  Minimal read — used by the DoD#1 assertion and nothing else in v0. */
  readQuarantineMarkers(): { target_id: string; rule: string }[] {
    return this.db
      .query("SELECT target_id, rule FROM quarantine_markers ORDER BY created_at ASC")
      .all() as { target_id: string; rule: string }[];
  }

  /**
   * ONE-TIME MIGRATION ONLY (v2-05 §3.8). NOT a per-dismiss path.
   * DELETE all machine-authored rows from distilled_facts (5e guard: human-pinned
   * facts survive). Used exclusively by the explicit migration script — never by the
   * incremental distiller's per-dismiss flow.
   */
  dropAllDistilledFacts(): void {
    this.db.query("DELETE FROM distilled_facts WHERE authored_by != 'human'").run();
  }

  /**
   * DEAD as of v2-03 (no live caller in the incremental path); slated for a follow-up dead-code pass, NOT removed in v2-05 (still has unit tests).
   *
   * Atomic replace of the machine projection (chunk 02, spec D5/D6/D7).
   *
   * ONE flat synchronous `db.transaction`:
   *   1. DELETE machine facts (authored_by != 'human') — 5e guard inline.
   *   2. INSERT each fact in `clean` into distilled_facts.
   *   3. INSERT one row per entry in `events` into distillation_events.
   *
   * IMPORTANT:
   * - No `await` inside — pure synchronous SQLite; the daemon's single connection
   *   never stalls mid-transaction (grill #6 seam; chunk 03 LLM call lives OUTSIDE).
   * - Does NOT call `insertDistilledFacts` or `dropAllDistilledFacts` (both wrap
   *   their own transactions — nested tx with bun:sqlite uses SAVEPOINT and must be
   *   avoided; this keeps it one flat tx).
   * - `facts_produced` recorded in each event row equals `clean.length` (the RESULTING
   *   projection size after this call, same value across all event rows in a run).
   */
  replaceProjection(
    clean: DistilledFact[],
    distillerVersion: string,
    events: { threadId: string; trigger: string; factsProduced: number }[],
  ): void {
    // Capture one timestamp for the entire atomic rebuild (MAJOR-1 fix part 1).
    // A single `now` means all machine fact rows share the same derived_at, which
    // makes the rowid ASC tie-breaker in readDistilledFactsForThread the sole
    // determinant of order within the machine projection. Because a full DELETE +
    // INSERT assigns rowids monotonically in insertion order, rowid ASC = the
    // provider's intended newest-first order. Per-row Date.now() caused later-
    // inserted (= older) facts to get a larger derived_at → DESC ranked them first
    // → LIMIT 20 filled with the oldest conversations.
    const now = Date.now();
    const insertFact = this.db.query(
      "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const insertEvent = this.db.query(
      "INSERT INTO distillation_events (id, thread_id, trigger, facts_produced, distiller_version, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const tx = this.db.transaction(() => {
      // 5e guard — inline: authored_by != 'human' (byte-for-byte meaning preserved)
      this.db.query("DELETE FROM distilled_facts WHERE authored_by != 'human'").run();
      for (const f of clean) {
        insertFact.run(
          crypto.randomUUID(),
          f.fact,
          f.provenance,
          f.scope,
          f.expiry ?? null,
          f.confidence,
          f.authored_by,
          now,
          distillerVersion,
        );
      }
      for (const e of events) {
        insertEvent.run(
          crypto.randomUUID(),
          e.threadId,
          e.trigger,
          e.factsProduced,
          distillerVersion,
          now,
        );
      }
    });
    tx();
  }

  /** INSERT a distillation event row into distillation_events. */
  insertDistillationEvent(threadId: string, trigger: string, factsProduced: number, distillerVersion: string): void {
    this.db
      .query(
        "INSERT INTO distillation_events (id, thread_id, trigger, facts_produced, distiller_version, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(crypto.randomUUID(), threadId, trigger, factsProduced, distillerVersion, Date.now());
  }

  /**
   * SELECT distillation_events for a thread, ordered by created_at ASC. Ties (same-millisecond
   * events) break on `rowid ASC` (hybrid-retrieval chunk-01 R3 — direction-matched to the ASC
   * read per the FIX-7 precedent `readMemoryActionEvents`; a DESC rowid on an ASC read would
   * interleave inconsistently).
   */
  readDistillationEvents(threadId: string): DistillationEventRow[] {
    return this.db
      .query("SELECT facts_produced, trigger, distiller_version, created_at FROM distillation_events WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(threadId) as DistillationEventRow[];
  }

  /**
   * Full archive read for a thread — returns ALL messages, ordered by turn_index ASC.
   * Honors tombstones (tombstoned rows surface as REDACTION_MARKER) and the same
   * "latest HUMAN correction wins, else latest correction" COALESCE as readThreadTail.
   * Used by Hatch.view (MF-05 T1.1) — additive SELECT only, no write-path change.
   *
   * IMPORTANT — same 5e caveat as readThreadTail: the COALESCE is NOT a second line of
   * defense; the guarantee rests entirely on WriteGate being the SOLE mutations writer.
   */
  readThreadArchive(threadId: string): { id: string; role: string; content: string }[] {
    const rows = this.db
      .query(
        `SELECT m.id AS id, m.role AS role, m.content AS content,
                MAX(CASE WHEN x.kind = 'tombstone' THEN 1 ELSE 0 END) AS tombstoned,
                COALESCE(
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                     ORDER BY created_at DESC LIMIT 1),
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction'
                     ORDER BY created_at DESC LIMIT 1)
                ) AS correction
         FROM messages m
         LEFT JOIN mutations x ON x.target_message_id = m.id
         WHERE m.thread_id = ?
         GROUP BY m.id
         ORDER BY m.turn_index ASC`,
      )
      .all(threadId) as TailRow[];
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.tombstoned ? REDACTION_MARKER : (r.correction ?? r.content),
    }));
  }

  /** hybrid-retrieval chunk-05 (spec §3.6): read the CURRENT (correction-honored) content + role
   *  for a set of message ids, honoring the "latest HUMAN correction wins, else latest correction"
   *  COALESCE (same as readThreadArchive). `tombstoned` is returned as a flag so memory_search can
   *  skip scrubbed rows (in practice scrub also deletes message_fts/message_embeddings, so a
   *  tombstoned id is never a ranker hit — this is belt-and-suspenders). `thread_id` lets the port
   *  (review-gate FIX 2) reframe a same-thread hit as "earlier in this conversation" rather than
   *  mislabeling it "a past conversation". Missing ids are absent. Same 5e caveat as
   *  readThreadArchive: the COALESCE is not a second line of defense. review-gate FIX 3: content is
   *  redacted to REDACTION_MARKER for tombstoned rows here too (mirrors readThreadArchive) — the
   *  port's tombstone skip is then belt-and-suspenders, not the only line of defense. */
  readArchiveMessagesByIds(ids: string[]): { id: string; role: string; content: string; tombstoned: boolean; thread_id: string }[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db.query(
      `SELECT m.id AS id, m.role AS role, m.content AS content, m.thread_id AS thread_id,
              MAX(CASE WHEN x.kind = 'tombstone' THEN 1 ELSE 0 END) AS tombstoned,
              COALESCE(
                (SELECT replacement_content FROM mutations
                   WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                   ORDER BY created_at DESC LIMIT 1),
                (SELECT replacement_content FROM mutations
                   WHERE target_message_id = m.id AND kind = 'correction'
                   ORDER BY created_at DESC LIMIT 1)
              ) AS correction
         FROM messages m
         LEFT JOIN mutations x ON x.target_message_id = m.id
        WHERE m.id IN (${placeholders})
        GROUP BY m.id`,
    ).all(...ids) as (TailRow & { thread_id: string })[];
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.tombstoned ? REDACTION_MARKER : (r.correction ?? r.content),
      tombstoned: r.tombstoned === 1,
      thread_id: r.thread_id,
    }));
  }

  /**
   * Like readThreadTail but returns message `id` field and honors tombstones
   * (redacts content to REDACTION_MARKER rather than omitting the row).
   * DumbTailProvider uses `id` for provenance and filters redacted rows itself.
   * MF-03 5e: same "latest HUMAN correction wins, else latest correction" precedence
   * as readThreadTail — the distiller sees the same human-wins content the tail does.
   *
   * IMPORTANT — same caveat as readThreadTail: this COALESCE is NOT a second line of
   * defense for role='user' rows. The 5e guarantee depends entirely on WriteGate being
   * the SOLE mutations writer and isHumanAuthored() refusing machine writes. Any future
   * second writer MUST replicate that check or it silently reopens the 5e hole.
   * Ref: MF-03 §5e, ADR-0012 decision 5e. */
  readThreadMessagesForDistill(threadId: string): MessageForDistillRow[] {
    const rows = this.db
      .query(
        `SELECT m.id AS id, m.role AS role, m.content AS content,
                MAX(CASE WHEN x.kind = 'tombstone' THEN 1 ELSE 0 END) AS tombstoned,
                COALESCE(
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                     ORDER BY created_at DESC LIMIT 1),
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction'
                     ORDER BY created_at DESC LIMIT 1)
                ) AS correction
         FROM messages m
         LEFT JOIN mutations x ON x.target_message_id = m.id
         WHERE m.thread_id = ?
         GROUP BY m.id
         ORDER BY m.turn_index ASC`,
      )
      .all(threadId) as TailRow[];
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.tombstoned ? REDACTION_MARKER : (r.correction ?? r.content),
    }));
  }

  /**
   * List all threads ordered by last_active_at DESC (T2.1a — additive SELECT only).
   * Used by GET /memory/threads to populate the History page thread list.
   * chunk-02: `status` added (additive; 'active' | 'dismissed', schema.ts:33). No new route.
   */
  listThreads(): { thread_id: string; title: string | null; last_active_at: number; status: string }[] {
    return this.db
      .query("SELECT thread_id, title, last_active_at, status FROM threads ORDER BY last_active_at DESC")
      .all() as { thread_id: string; title: string | null; last_active_at: number; status: string }[];
  }

  /**
   * Single-thread meta read (thread-forget 2e §3.3): status + last_active_at for ONE thread,
   * or null if absent. PK lookup — cheap. Consumed by Hatch.view (erased-husk banner render),
   * ThreadLifecycle.beginTurn (§3.3a erased-id exclusion), and WriteGate.edit (the forgotten-
   * thread write guard, chunk-01 review MINOR-2).
   */
  readThreadMeta(threadId: string): { thread_id: string; status: string; last_active_at: number } | null {
    return this.db
      .query("SELECT thread_id, status, last_active_at FROM threads WHERE thread_id = ?")
      .get(threadId) as { thread_id: string; status: string; last_active_at: number } | null;
  }

  /** Raw helpers used by WriteGate (mutations) — kept here so all SQL lives in the store. */
  rawDb(): Database {
    return this.db;
  }

  mirrorEvent(threadId: string, payload: Record<string, unknown>): void {
    this.mirror(threadId, payload);
  }

  /**
   * Rewrite the per-thread JSONL mirror so the message line for `messageId`
   * has its `content` replaced by REDACTION_MARKER.
   *
   * Called by WriteGate.forget() to enforce ARCHIVE-AS-TRUTH / spec §3.2
   * invariant 1: "the mirror never holds plaintext after a forget either."
   * This makes forget a rewrite (not purely append-only) for the mirror —
   * required by the plan's own contract, not a new design decision.
   */
  redactMirrorMessage(threadId: string, messageId: string): void {
    const mirrorPath = join(this.threadsDir, `${threadId}.jsonl`);
    if (!existsSync(mirrorPath)) return;
    const lines = readFileSync(mirrorPath, "utf8").split("\n");
    const rewritten = lines.map((line) => {
      if (!line) return line; // preserve trailing newline's empty string
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return line; // unparseable line — leave intact
      }
      if (parsed["event"] === "message" && parsed["id"] === messageId) {
        return JSON.stringify({ ...parsed, content: REDACTION_MARKER });
      }
      return line;
    });
    writeFileSync(mirrorPath, rewritten.join("\n"));
  }

  /**
   * Bulk mirror scrub for a whole-thread forget (spec §3.1a). ONE read-parse-rewrite pass
   * over the per-thread JSONL: every `event:"message"` line's `content` AND every
   * `event:"edit"` line's `replacement` become REDACTION_MARKER. All other lines are
   * preserved (append-only audit intent); unparseable lines are left intact (matches
   * redactMirrorMessage). Missing file → no-op. The file is NEVER deleted (rows-stay/
   * content-goes, same as the DB). DB-first ordering: call this AFTER the scrub tx commits.
   */
  redactMirrorThread(threadId: string): void {
    const mirrorPath = join(this.threadsDir, `${threadId}.jsonl`);
    if (!existsSync(mirrorPath)) return;
    const lines = readFileSync(mirrorPath, "utf8").split("\n");
    const rewritten = lines.map((line) => {
      if (!line) return line; // preserve trailing newline's empty string
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return line; // unparseable — leave intact
      }
      if (parsed["event"] === "message") return JSON.stringify({ ...parsed, content: REDACTION_MARKER });
      if (parsed["event"] === "edit") return JSON.stringify({ ...parsed, replacement: REDACTION_MARKER });
      return line;
    });
    writeFileSync(mirrorPath, rewritten.join("\n"));
  }

  close(): void {
    this.db.close();
  }

  // ── v2-02: stable-id delta primitives ─────────────────────────────────────

  /**
   * Insert ONE fact with a stable id, writing its derived rows in the SAME tx:
   *   distilled_facts (display text) + fact_fts (canonical match key) + fact_topics (tags).
   * Returns the stable id. v2-02 delta-apply primitive (spec §3.3) — the id stays put
   * across dismisses (no DELETE-all). `canonical`/`topics` come from the caller.
   */
  insertFact(f: InsertFactInput, distillerVersion: string): string {
    const id = crypto.randomUUID();
    const now = Date.now();
    const tx = this.db.transaction(() => {
      this.db.query(
        "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, f.fact, f.provenance, f.scope, f.expiry ?? null, f.confidence, f.authored_by, now, distillerVersion);
      this.writeFactDerived(id, f.canonical, f.topics);
    });
    tx();
    // hybrid-retrieval chunk-03: notify AFTER commit — a new fact is pending (no vector
    // to delete; there was never one). Never called from inside the tx above.
    this.notifyWrite();
    return id;
  }

  /** Durably record a fact's prior text for audit (spec §3.2 m4). STANDALONE primitive
   * (chunk scope) — callable independently of updateFactById; updateFactById calls it. */
  recordReplacedFact(factId: string, replacedText: string, ctx: { actor: string; reason?: string }): void {
    this.db.query(
      "INSERT INTO replaced_facts (id, fact_id, replaced_text, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), factId, replacedText, ctx.actor, ctx.reason ?? null, Date.now());
  }

  /**
   * REPLACE a fact's content in place (id UNCHANGED — stability), refreshing its
   * fact_fts + fact_topics rows and DURABLY recording the prior text (recordReplacedFact)
   * for audit (spec §3.2 m4). All in one tx. Returns false if `id` does not exist.
   * Does NOT do the 5e human-precedence / concurrency gating — that is the v2-03
   * delta-apply caller's job; this primitive is the unconditional in-place REPLACE.
   */
  updateFactById(id: string, u: UpdateFactInput, ctx: { actor: string; reason?: string }, distillerVersion: string): boolean {
    const tx = this.db.transaction((): boolean => {
      const prior = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (prior === null) return false;
      this.recordReplacedFact(id, prior.fact, ctx);
      // memory-fix-pass D4: provenance re-stamp rides the SAME UPDATE, branched on whether
      // the caller supplied one — omitted ⇒ unchanged (guards existing callers).
      if (u.provenance !== undefined) {
        this.db.query(
          "UPDATE distilled_facts SET fact = ?, confidence = ?, distiller_version = ?, derived_at = ?, provenance = ? WHERE id = ?",
        ).run(u.fact, u.confidence, distillerVersion, Date.now(), u.provenance, id);
      } else {
        this.db.query(
          "UPDATE distilled_facts SET fact = ?, confidence = ?, distiller_version = ?, derived_at = ? WHERE id = ?",
        ).run(u.fact, u.confidence, distillerVersion, Date.now(), id);
      }
      this.db.query("DELETE FROM fact_fts WHERE fact_id = ?").run(id);
      this.db.query("DELETE FROM fact_topics WHERE fact_id = ?").run(id);
      // hybrid-retrieval chunk-03: the fact's text just changed — its stored vector (if
      // any) no longer matches, so delete it; the row becomes pending again (spec §3.3 D3b).
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      this.writeFactDerived(id, u.canonical, u.topics);
      return true;
    });
    const applied = tx();
    // notify AFTER commit, never from inside the tx above; no-op kick if id was absent.
    if (applied) this.notifyWrite();
    return applied;
  }

  /**
   * Human fact-correction (chunk-05 FACT-EDIT; ADR-0012 5a "correct what the agent remembers").
   * REPLACE a fact's display text in place (id UNCHANGED — stability) AND stamp
   * authored_by='human', refreshing fact_fts + fact_topics and DURABLY recording the prior text
   * (recordReplacedFact) for audit (spec §3.2 m4 / ADR-0012 5c). All in one tx. Returns false if id absent.
   *
   * Distinct from updateFactById (the distiller's MACHINE replace): this stamps authored_by='human'
   * so the fact becomes 5e-protected — the never-replace-human demote (distiller-registration Q5 step 3)
   * makes every future machine REPLACE targeting it non-destructive, and factExistsByDedupKey suppresses
   * a demoted re-insert. Derived rows follow the human-fact convention (rebuildDerivedForHumanFacts):
   * canonical = normalizeFactText(newText), topics = [] (human facts carry no LLM tags).
   * provenance/scope/expiry/confidence/distiller_version are LEFT UNCHANGED — a human edit is not a
   * distiller output; provenance stays the read-affordance to the fact's origin.
   */
  editFactById(id: string, newText: string, ctx: { actor: string; reason?: string }): boolean {
    const tx = this.db.transaction((): boolean => {
      const prior = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (prior === null) return false;
      this.recordReplacedFact(id, prior.fact, ctx);
      // authored_by is ALWAYS stamped 'human' here — this primitive is for HUMAN correction only.
      // Do NOT reuse it for a machine ctx: it would promote a machine fact to 5e-protected
      // human-owned and invert never-replace-human. If 2c (agent memory-action) is ever wired
      // through editFact, close this (reject machine ctx in WriteGate.editFact, or honor
      // ctx.authored_by here).
      this.db.query("UPDATE distilled_facts SET fact = ?, authored_by = 'human', derived_at = ? WHERE id = ?")
        .run(newText, Date.now(), id);
      this.db.query("DELETE FROM fact_fts WHERE fact_id = ?").run(id);
      this.db.query("DELETE FROM fact_topics WHERE fact_id = ?").run(id);
      // hybrid-retrieval chunk-03: text changed — stale vector deleted, row pending again.
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      this.writeFactDerived(id, normalizeFactText(newText), []);
      return true;
    });
    const applied = tx();
    // notify AFTER commit, never from inside the tx above; no-op kick if id was absent.
    if (applied) this.notifyWrite();
    return applied;
  }

  /**
   * APPEND a same-kind item to a fact's display list (spec §3.2 m1, capped at
   * APPEND_LIST_CAP). The fact's `fact` text becomes prior + "; " + item; its fact_fts
   * canonical is REPLACED with `appendedCanonical` — the CALLER (v2-03) must pass the
   * FULL merged canonical (all items) so BM25 can still find the fact by its earlier
   * items. Returns false (refuse) if the fact already holds >= APPEND_LIST_CAP items
   * (the v2-03 distiller then emits a `new` fact instead) or if id absent.
   * List length counted by "; " separators + 1.
   */
  appendToFactById(id: string, item: string, appendedCanonical: string): boolean {
    const tx = this.db.transaction((): boolean => {
      const row = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (row === null) return false;
      const itemCount = row.fact.split("; ").length;
      if (itemCount >= APPEND_LIST_CAP) return false;
      const merged = `${row.fact}; ${item}`;
      this.db.query("UPDATE distilled_facts SET fact = ?, derived_at = ? WHERE id = ?").run(merged, Date.now(), id);
      this.db.query("UPDATE fact_fts SET canonical = ? WHERE fact_id = ?").run(appendedCanonical, id);
      // hybrid-retrieval chunk-03: the display text just changed (merged list) — the
      // stored vector (if any) no longer matches, so delete it; the row becomes pending
      // again (spec §3.3 D3b). No existing fact_fts/fact_topics DELETE here (this method
      // UPDATEs fact_fts.canonical in place) — the embedding leg still needs its own delete.
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      return true;
    });
    const applied = tx();
    // notify AFTER commit, never from inside the tx above; no-op kick if id/cap-refused.
    if (applied) this.notifyWrite();
    return applied;
  }

  /**
   * Read the durable replaced-text audit trail for a fact id (spec §3.2 m4). Ties (same-
   * millisecond replacements) break on `rowid ASC` (hybrid-retrieval chunk-01 R3 —
   * direction-matched ASC tie-break, same class of fix as `readForgottenFacts`/
   * `readDistillationEvents`).
   */
  readReplacedFacts(factId: string): ReplacedFactRow[] {
    return this.db.query(
      "SELECT replaced_text, actor, reason, created_at FROM replaced_facts WHERE fact_id = ? ORDER BY created_at ASC, rowid ASC",
    ).all(factId) as ReplacedFactRow[];
  }

  // ── 2c chunk-01: memory_action_events audit trail (spec §3.9 D9a/D9b) ──────────────────

  /** Record one durable memory-action audit event (applied OR refused — refusals are signal). */
  recordMemoryActionEvent(e: MemoryActionEventInput): void {
    this.db.query(
      "INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), e.thread_id, e.action, e.outcome, e.fact_text, e.actor, Date.now());
  }

  /**
   * Read all memory-action audit events for a thread, ordered by created_at ASC. Ties (two
   * events landing in the same millisecond) break on `rowid ASC` (2c-01 review FIX 7) — a
   * monotonic secondary so chunk-04's render order is deterministic rather than relying on
   * unspecified same-key SQL scan order.
   */
  readMemoryActionEvents(threadId: string): MemoryActionEventRow[] {
    return this.db.query(
      "SELECT action, outcome, fact_text, actor, created_at FROM memory_action_events WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC",
    ).all(threadId) as MemoryActionEventRow[];
  }

  /** Pre-resolve a distilled_facts row by id (D2c — the port derives typed results itself,
   *  never from a void return). Returns null if the id does not exist. */
  readFactById(id: string): DistilledFactRow | null {
    return this.db.query(
      "SELECT id, fact, provenance, scope, expiry, confidence, authored_by FROM distilled_facts WHERE id = ?",
    ).get(id) as DistilledFactRow | null;
  }

  /** hybrid-retrieval R2: read the fact_fts.canonical match key for a fact id (null if no
   *  fact_fts row — a legacy fact predating v2-02). MUST be read BEFORE any delete: the
   *  trg_distilled_facts_ad AFTER DELETE trigger removes the fact_fts row. */
  readCanonicalForFact(id: string): string | null {
    const row = this.db
      .query("SELECT canonical FROM fact_fts WHERE fact_id = ?")
      .get(id) as { canonical: string | null } | null;
    return row?.canonical ?? null;
  }

  /**
   * v2-05 migration (§3.8): rebuild fact_fts + fact_topics for every SURVIVING
   * human-authored fact. Human facts predate v2-02's derived tables, so they may
   * have NO fact_fts/fact_topics rows → invisible to fetchCandidates (BM25). The
   * AFTER DELETE trigger cannot ADD rows; only insertFact/updateFactById (private
   * writeFactDerived) do, neither reached by the wipe. This is the public,
   * migration-only path to (re)index human rows.
   * Idempotent: clears then re-writes derived rows per human id. canonical =
   * normalizeFactText(fact) (D-V4c: match on canonical; display stays the row's fact);
   * topics = [] (human facts carry no LLM tags). Returns the count of human rows reindexed.
   * distillerVersion param omitted: human rows are not associated with a distiller version
   * (they have no LLM-assigned version to overwrite), and the migration version string has
   * no target column to persist it to.
   */
  rebuildDerivedForHumanFacts(): number {
    const tx = this.db.transaction((): number => {
      const humans = this.db
        .query("SELECT id, fact FROM distilled_facts WHERE authored_by = 'human'")
        .all() as { id: string; fact: string }[];
      for (const h of humans) {
        this.db.query("DELETE FROM fact_fts WHERE fact_id = ?").run(h.id);
        this.db.query("DELETE FROM fact_topics WHERE fact_id = ?").run(h.id);
        this.db.query("INSERT INTO fact_fts (fact_id, canonical, topic) VALUES (?, ?, ?)")
          .run(h.id, normalizeFactText(h.fact), "");
      }
      return humans.length;
    });
    return tx();
  }

  /**
   * v2-05 migration (§3.8) — the ONLY sanctioned live-store ALTER (spec §9 forbids
   * ALTER on the per-dismiss path; this is the deliberate one-time migration touch
   * v2-03's R2 forward-flag named). Adds `distilled_through_turn INTEGER NOT NULL
   * DEFAULT -1` to a pre-v2-03 live thread_distill_state. Idempotent: PRAGMA-guards
   * so a v2-03+ fresh store is a no-op. Returns true if the column was added. Resets
   * the column-presence cache so subsequent reads see it.
   */
  ensureDistilledThroughTurnColumn(): boolean {
    const cols = this.db.query("PRAGMA table_info(thread_distill_state)").all() as { name: string }[];
    if (cols.some((c) => c.name === "distilled_through_turn")) return false;
    this.db.exec("ALTER TABLE thread_distill_state ADD COLUMN distilled_through_turn INTEGER NOT NULL DEFAULT -1;");
    this._distilledThroughTurnColumnPresent = null;
    return true;
  }

  /**
   * hybrid-retrieval R2 wiring [grill #5]: add the nullable `canonical` column to a pre-R2
   * live `forgotten_facts`. Mirrors ensureDistilledThroughTurnColumn's PRAGMA mechanics BUT is
   * wired to run ALWAYS from the constructor (that precedent is migration-script-only) — one
   * nullable column needs no separate script. Idempotent: a fresh store already has the column
   * via SCHEMA_DDL (PRAGMA finds it → no-op); an existing store lacks it → one cheap ALTER.
   * NOT NULL/DEFAULT deliberately omitted so legacy rows read back NULL (honest "no canonical
   * known" marker — no backfill fabrication).
   */
  private ensureForgottenFactsCanonicalColumn(): void {
    const cols = this.db.query("PRAGMA table_info(forgotten_facts)").all() as { name: string }[];
    if (cols.some((c) => c.name === "canonical")) return;
    this.db.exec("ALTER TABLE forgotten_facts ADD COLUMN canonical TEXT;");
  }

  /** Delete one fact by id. The AFTER DELETE trigger cleans fact_fts + fact_topics.
   * Returns true if a row was deleted. v2-04's fact-forget reuses this. */
  deleteFactById(id: string): boolean {
    const result = this.db.query("DELETE FROM distilled_facts WHERE id = ? RETURNING id").all(id);
    return result.length > 0;
  }

  /**
   * Contradiction-candidate pool for the distiller (spec §3.4 D-V4b — the FROZEN B1
   * invariant: "candidate set is never *reduced*… BM25 runs over the FULL corpus").
   *
   * v2-09 all-facts-below-cap path (primary at dogfood scale):
   *   When the total distilled-fact count is ≤ ALL_FACTS_CAP (50), returns ALL facts
   *   stably ordered (derived_at DESC, rowid DESC — newest first). This is MORE faithful
   *   to D-V4b's "never reduced" invariant than BM25, which silently drops a same-attribute
   *   fact when the tail language ≠ the canonical language (the demo-3 cross-language
   *   duplicate-colour root). LIMIT ALL_FACTS_CAP is a belt-and-suspenders bound.
   *
   * BM25 MATCH above-cap fallback (large-corpus path):
   *   When total > ALL_FACTS_CAP, falls back to the FTS5/BM25 MATCH path, returning
   *   the top CANDIDATE_TOP_K rows. This is the pre-v2-09 mechanism; as of hybrid-retrieval
   *   2d (chunk-04) it is the NO-RANKER FALLBACK only — the DISTILLER calls
   *   fetchCandidatesRanked, whose above-cap lane replaces this with the hybrid ranker
   *   (BM25 ∪ embedding-cosine, RRF-fused) when one is injected (setFactRanker). This method
   *   itself is UNCHANGED / byte-identical (frozen sync surface, v2 suite call sites).
   *   `query` is sanitized into a safe OR-of-quoted-terms (toFtsOrQuery) so punctuation
   *   can never produce a MATCH syntax error.
   *
   * The op:replace ordinal/candidateIds contract is invariant to pool size: the prompt's
   * numbered pool and candidateIds derive from one ordered list (this method's return).
   * expectedTargetText in the apply loop re-verifies the resolved row independently.
   */
  fetchCandidates(query: string): FactCandidate[] {
    const total = (this.db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;

    let rows: { id: string; fact: string }[];
    if (total <= ALL_FACTS_CAP) {
      // v2-09 all-facts path: return the FULL corpus, stably ordered (newest first).
      // This is MORE faithful to D-V4b ("never reduced") than BM25, which silently
      // drops a same-attribute fact when the tail language ≠ the canonical language
      // (the demo-3 cross-language duplicate-colour root). LIMIT ALL_FACTS_CAP is a
      // belt-and-suspenders bound (== total here) so the prompt section stays bounded.
      rows = this.db.query(
        `SELECT id, fact FROM distilled_facts ORDER BY derived_at DESC, rowid DESC LIMIT ?`,
      ).all(ALL_FACTS_CAP) as { id: string; fact: string }[];
    } else {
      // Above the cap: the BM25 MATCH path (unchanged — the large-corpus fallback).
      const ftsQuery = toFtsOrQuery(query);
      if (ftsQuery === "") return [];
      rows = this.db.query(
        `SELECT f.fact_id AS id, d.fact AS fact
           FROM fact_fts f
           JOIN distilled_facts d ON d.id = f.fact_id
           WHERE fact_fts MATCH ?
           ORDER BY bm25(fact_fts)
           LIMIT ?`,
      ).all(ftsQuery, CANDIDATE_TOP_K) as { id: string; fact: string }[];
    }

    return rows.map((r) => ({
      id: r.id,
      fact: r.fact,
      topics: (this.db.query("SELECT topic FROM fact_topics WHERE fact_id = ? ORDER BY topic").all(r.id) as { topic: string }[]).map((t) => t.topic),
    }));
  }

  /**
   * hybrid-retrieval chunk-04 (spec §3.5 D5a — Approach A1): the DISTILLER's candidate-fetch.
   * Async because the above-cap hybrid path embeds the query (cosine leg). Behavior:
   *  - total <= ALL_FACTS_CAP, OR no ranker injected  → delegate to the frozen sync
   *    fetchCandidates (all-facts below cap; BM25-only above cap w/o ranker) — BYTE-IDENTICAL.
   *  - total > ALL_FACTS_CAP AND ranker injected       → the hybrid ranker REPLACES BM25-only
   *    (spec §3.5 D5a; D-V4b UNION-then-rank; supersedes distiller-v2 D-V4a for this lane only).
   * The frozen sync fetchCandidates is UNCHANGED (v2 suite byte-identical); this is the
   * behavior change §4 note 1 warns about — the reviewer diffs the DISTILLER integration tests.
   */
  async fetchCandidatesRanked(query: string): Promise<FactCandidate[]> {
    const total = (this.db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;
    // NOTE (reviewer NIT-A1): the `!this.factRanker` half of this guard is production-DEAD —
    // index.ts always constructs + injects a HybridRanker via setFactRanker at startup. It
    // stays live for the migration script (no store wiring) and for tests exercising
    // fetchCandidatesRanked without an injected ranker (below-cap delegation proof).
    if (total <= ALL_FACTS_CAP || !this.factRanker) return this.fetchCandidates(query);
    const hits = await this.factRanker.searchFacts(query, CANDIDATE_TOP_K);
    const out: FactCandidate[] = [];
    for (const h of hits) {
      const row = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(h.id) as { fact: string } | null;
      if (!row) continue; // guard a rank↔hydrate race (a fact deleted mid-turn); negligible at scale
      out.push({
        id: h.id,
        fact: row.fact,
        topics: (this.db.query("SELECT topic FROM fact_topics WHERE fact_id = ? ORDER BY topic").all(h.id) as { topic: string }[]).map((t) => t.topic),
      });
    }
    return out;
  }

  /** hybrid-retrieval chunk-04 (spec §3.4): the FACTS BM25 leg — matches fact_fts.canonical.
   *  Returns ranked ids + the distilled_facts.rowid (the ranker's total tie-break source).
   *  `matchExpr` must be pre-sanitized via toFtsOrQuery (caller). "" ⇒ no rows. */
  searchFactsFts(matchExpr: string, k: number): { id: string; rowid: number }[] {
    if (matchExpr === "") return [];
    return this.db.query(
      `SELECT f.fact_id AS id, d.rowid AS rowid
         FROM fact_fts f JOIN distilled_facts d ON d.id = f.fact_id
        WHERE fact_fts MATCH ?
        ORDER BY bm25(fact_fts), d.rowid DESC
        LIMIT ?`,
    ).all(matchExpr, k) as { id: string; rowid: number }[];
  }

  /** hybrid-retrieval chunk-04 (spec §3.4): the ARCHIVE BM25 leg — matches message_fts.content.
   *  message_fts already excludes tombstoned/scrubbed rows by construction (chunk-03
   *  deleteMessageDerived). Quarantine/correction read-filtering is chunk-05's memory_search
   *  responsibility (spec §3.6) — NOT applied here. */
  searchMessagesFts(matchExpr: string, k: number): { id: string; rowid: number }[] {
    if (matchExpr === "") return [];
    return this.db.query(
      `SELECT f.message_id AS id, m.rowid AS rowid
         FROM message_fts f JOIN messages m ON m.id = f.message_id
        WHERE message_fts MATCH ?
        ORDER BY bm25(message_fts), m.rowid DESC
        LIMIT ?`,
    ).all(matchExpr, k) as { id: string; rowid: number }[];
  }

  // ── v2-02: thread mutation marker ─────────────────────────────────────────

  /** Bump the per-thread mutation marker (spec §3.3 D-V3b). Upserts the side-table
   * row so threads created before v2-02 get one lazily. Called on append/edit/forget —
   * NOT tied to last_active_at (which only append touches). Returns the new marker.
   * ON CONFLICT: only bumps marker — never modifies distilled_through_turn (sentinel -1
   * is preserved until advanceDistilledThroughTurn writes the real value). */
  bumpThreadMarker(threadId: string): number {
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 1, 0, -1)
       ON CONFLICT(thread_id) DO UPDATE SET marker = marker + 1`,
    ).run(threadId);
    return this.readThreadMarker(threadId);
  }

  /** Current mutation marker for a thread (0 if no state row yet). */
  readThreadMarker(threadId: string): number {
    const row = this.db.query("SELECT marker FROM thread_distill_state WHERE thread_id = ?").get(threadId) as { marker: number } | null;
    return row?.marker ?? 0;
  }

  /** Record the marker value the distiller has covered (v2-03 reads marker vs this to skip). */
  advanceDistilledThrough(threadId: string, marker: number): void {
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, ?, ?, -1)
       ON CONFLICT(thread_id) DO UPDATE SET distilled_through = excluded.distilled_through`,
    ).run(threadId, marker, marker);
  }

  /**
   * Read all three markers (0/0/0 if no row yet).
   *
   * R2 RESILIENT READ: on a pre-v2-03 live store the `distilled_through_turn` column
   * may not exist in `thread_distill_state` (the table was created without it and
   * `CREATE TABLE IF NOT EXISTS` is a no-op). A naive `SELECT distilled_through_turn`
   * would CRASH. Guard: PRAGMA table_info to detect absence; if absent, default to -1
   * — meaning the WHOLE thread is "new tail" (sentinel "never distilled yet") until
   * v2-05 adds the column via migration. Any interim duplicates from default-(-1)
   * whole-thread reads are wiped by v2-05 §3.8.
   */
  readThreadDistillState(threadId: string): ThreadDistillState {
    if (!this._hasDistilledThroughTurnColumn()) {
      const row = this.db.query("SELECT marker, distilled_through FROM thread_distill_state WHERE thread_id = ?").get(threadId) as { marker: number; distilled_through: number } | null;
      return row ? { ...row, distilled_through_turn: -1 } : { marker: 0, distilled_through: 0, distilled_through_turn: -1 };
    }
    const row = this.db.query("SELECT marker, distilled_through, distilled_through_turn FROM thread_distill_state WHERE thread_id = ?").get(threadId) as ThreadDistillState | null;
    return row ?? { marker: 0, distilled_through: 0, distilled_through_turn: -1 };
  }

  /**
   * Returns messages with turn_index > sinceTurn, tombstone/quarantine-honored,
   * applying the same "latest HUMAN correction wins, else latest correction" COALESCE
   * as readThreadMessagesForDistill. Ordered ASC by turn_index.
   * sinceTurn = 0 ⇒ whole thread (first distill of a thread).
   * Used by v2-03 SmartDistillerProvider + DumbTailProvider for new-tail incremental reads.
   */
  readNewTailSince(threadId: string, sinceTurn: number): MessageForDistillRow[] {
    const rows = this.db
      .query(
        `SELECT m.id AS id, m.role AS role, m.content AS content,
                MAX(CASE WHEN x.kind = 'tombstone' THEN 1 ELSE 0 END) AS tombstoned,
                COALESCE(
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                     ORDER BY created_at DESC LIMIT 1),
                  (SELECT replacement_content FROM mutations
                     WHERE target_message_id = m.id AND kind = 'correction'
                     ORDER BY created_at DESC LIMIT 1)
                ) AS correction
         FROM messages m
         LEFT JOIN mutations x ON x.target_message_id = m.id
         WHERE m.thread_id = ? AND m.turn_index > ?
         GROUP BY m.id
         ORDER BY m.turn_index ASC`,
      )
      .all(threadId, sinceTurn) as TailRow[];
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.tombstoned ? REDACTION_MARKER : (r.correction ?? r.content),
    }));
  }

  /** COALESCE(MAX(turn_index), 0) for a thread — the highest turn_index stored, or 0. */
  maxTurnIndex(threadId: string): number {
    const row = this.db
      .query("SELECT COALESCE(MAX(turn_index), 0) AS n FROM messages WHERE thread_id = ?")
      .get(threadId) as { n: number };
    return row.n;
  }

  /**
   * Advance the distilled_through_turn watermark (upsert).
   * R2: only written on stores that have the column (fresh v2-03+); never called
   * on pre-v2-03 live stores in the per-dismiss path (column guard in readThreadDistillState).
   * INSERT initializes distilled_through_turn to the supplied value; ON CONFLICT only
   * updates distilled_through_turn (not marker or distilled_through).
   */
  advanceDistilledThroughTurn(threadId: string, turn: number): void {
    if (!this._hasDistilledThroughTurnColumn()) return; // R2: no-op on pre-v2-03 store shape
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 0, 0, ?)
       ON CONFLICT(thread_id) DO UPDATE SET distilled_through_turn = excluded.distilled_through_turn`,
    ).run(threadId, turn);
  }

  /**
   * R2 column-presence cache: PRAGMA table_info to check whether the `distilled_through_turn`
   * column exists in `thread_distill_state`. Cached after first check — schema cannot change
   * at runtime. Returns true for fresh v2-03+ stores; false for pre-v2-03 live stores.
   */
  private _distilledThroughTurnColumnPresent: boolean | null = null;
  private _hasDistilledThroughTurnColumn(): boolean {
    if (this._distilledThroughTurnColumnPresent !== null) {
      return this._distilledThroughTurnColumnPresent;
    }
    const cols = this.db.query("PRAGMA table_info(thread_distill_state)").all() as { name: string }[];
    this._distilledThroughTurnColumnPresent = cols.some((c) => c.name === "distilled_through_turn");
    return this._distilledThroughTurnColumnPresent;
  }

  /** Write the derived fact_fts + fact_topics rows for a fact id: one fact_fts row
   * carrying the space-joined topics string; one fact_topics row PER topic.
   * Private; called inside insertFact/updateFactById txns. */
  private writeFactDerived(id: string, canonical: string, topics: string[]): void {
    this.db.query("INSERT INTO fact_fts (fact_id, canonical, topic) VALUES (?, ?, ?)")
      .run(id, canonical, topics.join(" "));
    const insTopic = this.db.query("INSERT INTO fact_topics (fact_id, topic) VALUES (?, ?)");
    for (const t of topics) insTopic.run(id, t);
  }

  // ── hybrid-retrieval chunk-03: embedding storage (spec §3.3 D3a/D3b) ───────────────────
  // "Pending = a query" — a row lacking a fact_embeddings/message_embeddings row for the
  // CURRENT model_id is pending. No persisted queue; restart-safe by construction. All SQL
  // for the embedding lifecycle lives HERE (the store owns SQL; the drain only orchestrates).

  /** Distilled facts with no `fact_embeddings` row for `modelId` — the drain's fact-side
   *  pending scan. Stably ordered by insertion (rowid ASC) so a paginated drain makes
   *  monotonic progress across restarts. */
  pendingFactEmbeddings(modelId: string, limit: number): { id: string; fact: string }[] {
    return this.db.query(
      `SELECT d.id, d.fact FROM distilled_facts d
       LEFT JOIN fact_embeddings e ON e.fact_id = d.id AND e.model_id = ?
       WHERE e.fact_id IS NULL
       ORDER BY d.rowid LIMIT ?`,
    ).all(modelId, limit) as { id: string; fact: string }[];
  }

  /** Messages with no `message_embeddings` row for `modelId`, EXCLUDING scrubbed
   *  (REDACTION_MARKER content) and tombstoned rows — the drain's message-side pending
   *  scan. This is the scrub-race guard's SCAN half (the other half is the in-tx re-check
   *  inside upsertMessageEmbedding — spec [grill #1]). */
  pendingMessageEmbeddings(modelId: string, limit: number): { id: string; content: string }[] {
    return this.db.query(
      `SELECT m.id, m.content FROM messages m
       LEFT JOIN message_embeddings e ON e.message_id = m.id AND e.model_id = ?
       WHERE e.message_id IS NULL
         AND m.content != ?
         AND NOT EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')
       ORDER BY m.rowid LIMIT ?`,
    ).all(modelId, REDACTION_MARKER, limit) as { id: string; content: string }[];
  }

  /** Upsert one fact's vector, RE-CHECKING the fact still exists inside the write tx
   *  (a fact could have been deleted between the drain's scan and this call). Returns
   *  "skipped" (no-op) if absent — the AFTER DELETE trigger already cleaned up otherwise. */
  upsertFactEmbedding(factId: string, modelId: string, dims: number, vector: Uint8Array): "written" | "skipped" {
    const tx = this.db.transaction((): "written" | "skipped" => {
      const exists = this.db.query("SELECT 1 FROM distilled_facts WHERE id = ?").get(factId);
      if (exists === null) return "skipped";
      this.db.query(
        "INSERT OR REPLACE INTO fact_embeddings (fact_id, model_id, dims, vector, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(factId, modelId, dims, vector, Date.now());
      return "written";
    });
    return tx();
  }

  /** Upsert one message's vector, RE-CHECKING inside the write tx that the message is
   *  neither absent, scrubbed (REDACTION_MARKER), nor tombstoned since the drain's scan —
   *  THIS in-tx re-check is the scrub-race guard (spec [grill #1]); do not move it outside
   *  the tx. Returns "skipped" (no-op, no vector persisted) in any of those cases. */
  upsertMessageEmbedding(messageId: string, modelId: string, dims: number, vector: Uint8Array): "written" | "skipped" {
    const tx = this.db.transaction((): "written" | "skipped" => {
      const row = this.db.query("SELECT content FROM messages WHERE id = ?").get(messageId) as { content: string } | null;
      if (row === null) return "skipped";
      if (row.content === REDACTION_MARKER) return "skipped";
      const tombstoned = this.db
        .query("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone' LIMIT 1")
        .get(messageId);
      if (tombstoned !== null) return "skipped";
      this.db.query(
        "INSERT OR REPLACE INTO message_embeddings (message_id, model_id, dims, vector, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(messageId, modelId, dims, vector, Date.now());
      return "written";
    });
    return tx();
  }

  /** Delete a message's derived embedding-plane rows (message_embeddings + message_fts).
   *  NO own transaction — call this WITHIN an existing tx (WriteGate.forget's scrub tx,
   *  Task 5), so the scrub and the derived-row cleanup commit atomically. */
  deleteMessageDerived(messageId: string): void {
    this.db.query("DELETE FROM message_embeddings WHERE message_id = ?").run(messageId);
    this.db.query("DELETE FROM message_fts WHERE message_id = ?").run(messageId);
  }

  /** Raw fact vectors for `modelId` — chunk-04's cosine leg consumes this (chunk-03 only
   *  provides + tests it). Rows stamped with a DIFFERENT model_id are EXCLUDED (vectors
   *  from different models are never compared — ADR-0017 dec.3); a loud console.warn
   *  fires when any are excluded. hybrid-retrieval chunk-04: also carries the corpus
   *  `rowid` (distilled_facts.rowid) — the ranker's total tie-break source (D4b) — and the
   *  warn is throttled to once per store per table (handoff (b): the ranker reads vectors on
   *  every call; an un-throttled warn would spam). */
  readFactVectors(modelId: string): { id: string; rowid: number; vector: Uint8Array; dims: number }[] {
    const rows = this.db.query(
      `SELECT e.fact_id AS id, d.rowid AS rowid, e.vector AS vector, e.dims AS dims
         FROM fact_embeddings e JOIN distilled_facts d ON d.id = e.fact_id
        WHERE e.model_id = ?`,
    ).all(modelId) as { id: string; rowid: number; vector: Uint8Array; dims: number }[];
    this.warnMixedModelOnce("fact_embeddings", modelId);
    return rows;
  }

  /** Raw message vectors for `modelId` — same mixed-model exclusion contract + rowid/throttle
   *  as readFactVectors. */
  readMessageVectors(modelId: string): { id: string; rowid: number; vector: Uint8Array; dims: number }[] {
    const rows = this.db.query(
      `SELECT e.message_id AS id, m.rowid AS rowid, e.vector AS vector, e.dims AS dims
         FROM message_embeddings e JOIN messages m ON m.id = e.message_id
        WHERE e.model_id = ?`,
    ).all(modelId) as { id: string; rowid: number; vector: Uint8Array; dims: number }[];
    this.warnMixedModelOnce("message_embeddings", modelId);
    return rows;
  }

  /** hybrid-retrieval chunk-04 handoff (b): warn AT MOST once per store per table when
   *  rows stamped with a different model_id are being excluded from the cosine leg
   *  (ranker reads vectors on every call — an un-throttled warn would spam). */
  private warnMixedModelOnce(table: "fact_embeddings" | "message_embeddings", modelId: string): void {
    if (this.mixedModelWarned.has(table)) return;
    const excluded = (this.db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE model_id != ?`).get(modelId) as { n: number }).n;
    if (excluded > 0) {
      this.mixedModelWarned.add(table);
      console.warn(`[embedding] excluding ${excluded} ${table} row(s) from a different model_id (mixed-model exclusion)`);
    }
  }

  /**
   * Idempotent one-time indexing: insert `message_fts` rows for every non-tombstoned,
   * non-scrubbed message that doesn't already have one. Used by the backfill script
   * (Task 6) and by any live store that predates chunk-03. Returns the number of rows
   * actually inserted.
   *
   * NOTE: deliberately NOT `INSERT ... .run(...).changes` — sqlite's changes() count on an
   * FTS5 virtual table reflects its internal shadow-table writes (empirically ~5x the
   * logical row count), not the logical row count the caller wants. A before/after
   * COUNT(*) diff on message_fts itself is the correct, deterministic measure.
   */
  backfillMessageFts(): number {
    const before = (this.db.query("SELECT COUNT(*) AS n FROM message_fts").get() as { n: number }).n;
    this.db.query(
      `INSERT INTO message_fts (message_id, content)
       SELECT m.id, m.content FROM messages m
       WHERE m.content != ?
         AND NOT EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')
         AND NOT EXISTS (SELECT 1 FROM message_fts f WHERE f.message_id = m.id)`,
    ).run(REDACTION_MARKER);
    const after = (this.db.query("SELECT COUNT(*) AS n FROM message_fts").get() as { n: number }).n;
    return after - before;
  }

  private nextTurnIndex(threadId: string): number {
    const row = this.db
      .query("SELECT COALESCE(MAX(turn_index) + 1, 0) AS n FROM messages WHERE thread_id = ?")
      .get(threadId) as { n: number };
    return row.n;
  }

  private mirror(threadId: string, payload: Record<string, unknown>): void {
    appendFileSync(join(this.threadsDir, `${threadId}.jsonl`), JSON.stringify(payload) + "\n");
  }
}
