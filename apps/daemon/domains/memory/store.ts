import { type Database, openDb } from "@agentic/kernel";
import { mkdirSync, appendFileSync, readFileSync, openSync, ftruncateSync, fstatSync, readSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA_DDL, REDACTION_MARKER } from "./schema.js";
import { ensureMessageInputColumn } from "./action-records.js";
import type { SessionMessage, TailMeta } from "./memory-provider.js";
import type { DistilledFact } from "./memory-provider.js";
import { normalizeFactText, dedupConnectorKey } from "./normalize-fact-text.js";

export interface MemoryStoreOptions {
  dataDir: string;
}

export const CANDIDATE_TOP_K = 10;
export const ALL_FACTS_CAP = 50;
export const APPEND_LIST_CAP = 8;
const ONE_CHAR_PER_BYTE = "latin1";

export interface InsertFactInput {
  fact: string;
  canonical: string;
  provenance: string;
  scope: "cross-thread" | "global";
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
  provenance?: string;
}

export interface ReplacedFactRow {
  replaced_text: string;
  actor: string | null;
  reason: string | null;
  created_at: number;
}

export interface FactCandidate {
  id: string;
  fact: string;
  topics: string[];
}

export interface RankedCandidateHit { id: string; score: number; }
export interface FactCandidateRanker {
  searchFacts(query: string, k: number): Promise<RankedCandidateHit[]>;
}

export interface ThreadDistillState {
  marker: number;
  distilled_through: number;
  distilled_through_turn: number;
}

export interface QuarantineMarkerInput {
  target_id: string;
  rule: string;
}

export interface ForgottenFactInput {
  raw_text: string;
  canonical?: string | null;
  provenance: string | null;
  actor: string;
  reason?: string;
  authored_by: "human" | "machine";
}

export interface ForgottenFactRow {
  normalized_text: string;
  raw_text: string;
  provenance: string | null;
}

export interface MemoryActionEventInput {
  thread_id: string;
  action: "forget" | "remember" | "reassert";
  outcome: string;
  fact_text: string;
  actor: string;
}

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

export function isMessageId(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

export function isUuidShaped(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

export function toFtsOrQuery(raw: string): string {
  const tokens = raw.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" OR ");
}

export class MemoryStore {
  private readonly db: Database;
  private readonly threadsDir: string;
  private writeObserver?: () => void;
  private factRanker: FactCandidateRanker | null = null;
  private mixedModelWarned = new Set<string>();

  constructor(opts: MemoryStoreOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.threadsDir = join(opts.dataDir, "threads");
    mkdirSync(this.threadsDir, { recursive: true });
    this.db = openDb(join(opts.dataDir, "memory.sqlite"));
    this.db.exec(SCHEMA_DDL);
    this.ensureForgottenFactsCanonicalColumn();
    ensureMessageInputColumn(this.db);
  }

  setWriteObserver(fn: () => void): void {
    this.writeObserver = fn;
  }

  setFactRanker(ranker: FactCandidateRanker | null): void { this.factRanker = ranker; }

  private notifyWrite(): void {
    this.writeObserver?.();
  }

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

  appendMessages(threadId: string, messages: SessionMessage[], sessionId: string): string[] {
    const now = Date.now();
    const base = this.nextTurnIndex(threadId);
    const ids: string[] = [];
    const mirrorLines: Record<string, unknown>[] = [];
    const insert = this.db.query(
      "INSERT INTO messages (id, thread_id, turn_index, role, content, created_at, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const insertFts = this.db.query("INSERT INTO message_fts (message_id, content) VALUES (?, ?)");
    const tx = this.db.transaction(() => {
      messages.forEach((m, i) => {
        const id = crypto.randomUUID();
        insert.run(id, threadId, base + i, m.role, m.content, now, sessionId);
        insertFts.run(id, m.content);
        ids.push(id);
        mirrorLines.push({ event: "message", id, turn_index: base + i, role: m.role, content: m.content, session_id: sessionId, created_at: now });
      });
      this.db.query("UPDATE threads SET last_active_at = ? WHERE thread_id = ?").run(now, threadId);
      this.db.query(
        `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 1, 0, -1)
         ON CONFLICT(thread_id) DO UPDATE SET marker = marker + 1`,
      ).run(threadId);
    });
    tx();
    this.mirrorCommitted(threadId, mirrorLines);
    this.notifyWrite();
    return ids;
  }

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

  readThreadTailMeta(threadId: string, limit: number): TailMeta[] {
    const sql = "SELECT id, session_id AS sessionId, created_at AS createdAt FROM messages WHERE thread_id = ? ORDER BY turn_index DESC LIMIT ?";
    return (this.db.query(sql).all(threadId, limit) as TailMeta[]).reverse();
  }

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

  readDistilledFacts(limit: number): DistilledFactRow[] {
    const rows = this.db
      .query("SELECT id, fact, provenance, scope, expiry, confidence, authored_by FROM distilled_facts ORDER BY derived_at DESC LIMIT ?")
      .all(limit) as DistilledFactRow[];
    return rows;
  }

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
      if (r.normalized_text === norm || dedupConnectorKey(r.normalized_text) === conn) return true;
      if (r.canonical !== null && r.canonical !== "" && canonNorm !== "") {
        if (normalizeFactText(r.canonical) === canonNorm || dedupConnectorKey(r.canonical) === canonConn) return true;
      }
      return false;
    });
  }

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

  deleteMachineFactsByForget(provenance: string, normalizedText: string): number {
    const tx = this.db.transaction((): number => {
      const candidates = this.db
        .query("SELECT id, fact, provenance FROM distilled_facts WHERE authored_by != 'human'")
        .all() as { id: string; fact: string; provenance: string }[];

      const toDelete = candidates.filter(
        (c) => c.provenance === provenance || normalizeFactText(c.fact) === normalizedText,
      );

      if (toDelete.length === 0) return 0;

      for (const row of toDelete) {
        this.deleteFactById(row.id);
      }
      return toDelete.length;
    });
    return tx();
  }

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

  readInjectableFacts(limit: number): DistilledFactRow[] {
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

    const filtered: DistilledFactRow[] = [];
    for (const row of candidates) {
      if (this.isFactLive(row, now)) filtered.push(row);
      if (filtered.length >= limit) break;
    }

    return filtered;
  }

  isFactLive(row: DistilledFactRow, now: number): boolean {
    if (row.expiry !== null && row.expiry <= now) return false;
    return true;
  }

  factExistsByDedupKey(text: string): boolean {
    const norm = normalizeFactText(text);
    if (norm === "") return false;
    const conn = dedupConnectorKey(text);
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

  isMessageTombstoned(messageId: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone'")
      .get(messageId);
    return row !== null;
  }

  tombstoneFact(provenance: string, ctx: { actor: string; authored_by: "human" | "machine" }, reason?: string): boolean {
    if (isMessageId(provenance)) {
      throw new Error(
        `[MemoryStore] tombstoneFact received a UUID-shaped provenance ("${provenance}"). ` +
        `Use forget() to tombstone+scrub a message; forgetFact is for distilled-fact provenances only (e.g. "thread:<uuid>").`,
      );
    }
    if (ctx.authored_by === "machine") {
      const factRow = this.db
        .query("SELECT authored_by FROM distilled_facts WHERE provenance = ? AND authored_by = 'human' LIMIT 1")
        .get(provenance) as { authored_by: string } | null;
      if (factRow !== null) {
        return false;
      }
    }
    this.db
      .query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', ?, ?, NULL, ?, ?)",
      )
      .run(crypto.randomUUID(), provenance, ctx.actor, reason ?? null, ctx.authored_by, Date.now());
    return true;
  }

  isFactTombstoned(provenance: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM mutations WHERE target_message_id = ? AND kind = 'tombstone'")
      .get(provenance);
    return row !== null;
  }

  recordQuarantine(e: QuarantineMarkerInput): void {
    this.db
      .query("INSERT OR IGNORE INTO quarantine_markers (id, target_id, rule, created_at) VALUES (?, ?, ?, ?)")
      .run(crypto.randomUUID(), e.target_id, e.rule, Date.now());
  }

  isMessageQuarantined(messageId: string): boolean {
    const row = this.db
      .query("SELECT 1 FROM quarantine_markers WHERE target_id = ? LIMIT 1")
      .get(messageId);
    return row !== null;
  }

  readQuarantineMarkers(): { target_id: string; rule: string }[] {
    return this.db
      .query("SELECT target_id, rule FROM quarantine_markers ORDER BY created_at ASC")
      .all() as { target_id: string; rule: string }[];
  }

  dropAllDistilledFacts(): void {
    this.db.query("DELETE FROM distilled_facts WHERE authored_by != 'human'").run();
  }

  replaceProjection(
    clean: DistilledFact[],
    distillerVersion: string,
    events: { threadId: string; trigger: string; factsProduced: number }[],
  ): void {
    const now = Date.now();
    const insertFact = this.db.query(
      "INSERT INTO distilled_facts (id, fact, provenance, scope, expiry, confidence, authored_by, derived_at, distiller_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const insertEvent = this.db.query(
      "INSERT INTO distillation_events (id, thread_id, trigger, facts_produced, distiller_version, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const tx = this.db.transaction(() => {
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

  insertDistillationEvent(threadId: string, trigger: string, factsProduced: number, distillerVersion: string): void {
    this.db
      .query(
        "INSERT INTO distillation_events (id, thread_id, trigger, facts_produced, distiller_version, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(crypto.randomUUID(), threadId, trigger, factsProduced, distillerVersion, Date.now());
  }

  readDistillationEvents(threadId: string): DistillationEventRow[] {
    return this.db
      .query("SELECT facts_produced, trigger, distiller_version, created_at FROM distillation_events WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(threadId) as DistillationEventRow[];
  }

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

  listThreads(): { thread_id: string; title: string | null; last_active_at: number; status: string }[] {
    return this.db
      .query("SELECT thread_id, title, last_active_at, status FROM threads ORDER BY last_active_at DESC")
      .all() as { thread_id: string; title: string | null; last_active_at: number; status: string }[];
  }

  readThreadMeta(threadId: string): { thread_id: string; status: string; last_active_at: number } | null {
    return this.db
      .query("SELECT thread_id, status, last_active_at FROM threads WHERE thread_id = ?")
      .get(threadId) as { thread_id: string; status: string; last_active_at: number } | null;
  }

  rawDb(): Database {
    return this.db;
  }

  mirrorEvent(threadId: string, payload: Record<string, unknown>): void {
    this.mirror(threadId, payload);
  }

  redactMirrorMessage(threadId: string, messageId: string | ReadonlySet<string>): void {
    const forgotten: ReadonlySet<string> = typeof messageId === "string" ? new Set([messageId]) : messageId;
    const ids: ReadonlySet<unknown> = forgotten;
    let fd: number;
    try { fd = openSync(join(this.threadsDir, `${threadId}.jsonl`), "r+"); } catch (e) { if ((e as { code?: unknown }).code === "ENOENT") return; throw e; }
    try {
      const lines = readFileSync(fd, ONE_CHAR_PER_BYTE).split("\n");
      const rewritten = lines.map((line) => {
        if (!line) return line;
        let json: unknown;
        try { json = JSON.parse(line); } catch { return [...forgotten].some((id) => line.includes(id)) ? JSON.stringify(REDACTION_MARKER) : line; }
        if (typeof json !== "object" || json === null || Array.isArray(json)) return line;
        const parsed = json as Record<string, unknown>;
        if (parsed["event"] === "message" && ids.has(parsed["id"])) return JSON.stringify({ ...parsed, content: REDACTION_MARKER });
        if (parsed["event"] === "edit" && ids.has(parsed["target_message_id"])) return JSON.stringify({ ...parsed, replacement: REDACTION_MARKER });
        return line;
      });
      if (rewritten.some((line, i) => line !== lines[i])) { ftruncateSync(fd, 0); writeSync(fd, rewritten.join("\n"), 0, ONE_CHAR_PER_BYTE); }
    } finally { closeSync(fd); }
  }

  close(): void {
    this.db.close();
  }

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
    this.notifyWrite();
    return id;
  }

  recordReplacedFact(factId: string, replacedText: string, ctx: { actor: string; reason?: string }): void {
    this.db.query(
      "INSERT INTO replaced_facts (id, fact_id, replaced_text, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), factId, replacedText, ctx.actor, ctx.reason ?? null, Date.now());
  }

  updateFactById(id: string, u: UpdateFactInput, ctx: { actor: string; reason?: string }, distillerVersion: string): boolean {
    const tx = this.db.transaction((): boolean => {
      const prior = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (prior === null) return false;
      this.recordReplacedFact(id, prior.fact, ctx);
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
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      this.writeFactDerived(id, u.canonical, u.topics);
      return true;
    });
    const applied = tx();
    if (applied) this.notifyWrite();
    return applied;
  }

  editFactById(id: string, newText: string, ctx: { actor: string; reason?: string }): boolean {
    const tx = this.db.transaction((): boolean => {
      const prior = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (prior === null) return false;
      this.recordReplacedFact(id, prior.fact, ctx);
      this.db.query("UPDATE distilled_facts SET fact = ?, authored_by = 'human', derived_at = ? WHERE id = ?")
        .run(newText, Date.now(), id);
      this.db.query("DELETE FROM fact_fts WHERE fact_id = ?").run(id);
      this.db.query("DELETE FROM fact_topics WHERE fact_id = ?").run(id);
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      this.writeFactDerived(id, normalizeFactText(newText), []);
      return true;
    });
    const applied = tx();
    if (applied) this.notifyWrite();
    return applied;
  }

  appendToFactById(id: string, item: string, appendedCanonical: string): boolean {
    const tx = this.db.transaction((): boolean => {
      const row = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(id) as { fact: string } | null;
      if (row === null) return false;
      const itemCount = row.fact.split("; ").length;
      if (itemCount >= APPEND_LIST_CAP) return false;
      const merged = `${row.fact}; ${item}`;
      this.db.query("UPDATE distilled_facts SET fact = ?, derived_at = ? WHERE id = ?").run(merged, Date.now(), id);
      this.db.query("UPDATE fact_fts SET canonical = ? WHERE fact_id = ?").run(appendedCanonical, id);
      this.db.query("DELETE FROM fact_embeddings WHERE fact_id = ?").run(id);
      return true;
    });
    const applied = tx();
    if (applied) this.notifyWrite();
    return applied;
  }

  readReplacedFacts(factId: string): ReplacedFactRow[] {
    return this.db.query(
      "SELECT replaced_text, actor, reason, created_at FROM replaced_facts WHERE fact_id = ? ORDER BY created_at ASC, rowid ASC",
    ).all(factId) as ReplacedFactRow[];
  }

  recordMemoryActionEvent(e: MemoryActionEventInput): void {
    this.db.query(
      "INSERT INTO memory_action_events (id, thread_id, action, outcome, fact_text, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), e.thread_id, e.action, e.outcome, e.fact_text, e.actor, Date.now());
  }

  readMemoryActionEvents(threadId: string): MemoryActionEventRow[] {
    return this.db.query(
      "SELECT action, outcome, fact_text, actor, created_at FROM memory_action_events WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC",
    ).all(threadId) as MemoryActionEventRow[];
  }

  readFactById(id: string): DistilledFactRow | null {
    return this.db.query(
      "SELECT id, fact, provenance, scope, expiry, confidence, authored_by FROM distilled_facts WHERE id = ?",
    ).get(id) as DistilledFactRow | null;
  }

  readCanonicalForFact(id: string): string | null {
    const row = this.db
      .query("SELECT canonical FROM fact_fts WHERE fact_id = ?")
      .get(id) as { canonical: string | null } | null;
    return row?.canonical ?? null;
  }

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

  ensureDistilledThroughTurnColumn(): boolean {
    const cols = this.db.query("PRAGMA table_info(thread_distill_state)").all() as { name: string }[];
    if (cols.some((c) => c.name === "distilled_through_turn")) return false;
    this.db.exec("ALTER TABLE thread_distill_state ADD COLUMN distilled_through_turn INTEGER NOT NULL DEFAULT -1;");
    this._distilledThroughTurnColumnPresent = null;
    return true;
  }

  private ensureForgottenFactsCanonicalColumn(): void {
    const cols = this.db.query("PRAGMA table_info(forgotten_facts)").all() as { name: string }[];
    if (cols.some((c) => c.name === "canonical")) return;
    this.db.exec("ALTER TABLE forgotten_facts ADD COLUMN canonical TEXT;");
  }

  deleteFactById(id: string): boolean {
    const result = this.db.query("DELETE FROM distilled_facts WHERE id = ? RETURNING id").all(id);
    return result.length > 0;
  }

  fetchCandidates(query: string): FactCandidate[] {
    const total = (this.db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;

    let rows: { id: string; fact: string }[];
    if (total <= ALL_FACTS_CAP) {
      rows = this.db.query(
        `SELECT id, fact FROM distilled_facts ORDER BY derived_at DESC, rowid DESC LIMIT ?`,
      ).all(ALL_FACTS_CAP) as { id: string; fact: string }[];
    } else {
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

  async fetchCandidatesRanked(query: string): Promise<FactCandidate[]> {
    const total = (this.db.query("SELECT COUNT(*) AS n FROM distilled_facts").get() as { n: number }).n;
    if (total <= ALL_FACTS_CAP || !this.factRanker) return this.fetchCandidates(query);
    const hits = await this.factRanker.searchFacts(query, CANDIDATE_TOP_K);
    const out: FactCandidate[] = [];
    for (const h of hits) {
      const row = this.db.query("SELECT fact FROM distilled_facts WHERE id = ?").get(h.id) as { fact: string } | null;
      if (!row) continue;
      out.push({
        id: h.id,
        fact: row.fact,
        topics: (this.db.query("SELECT topic FROM fact_topics WHERE fact_id = ? ORDER BY topic").all(h.id) as { topic: string }[]).map((t) => t.topic),
      });
    }
    return out;
  }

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

  bumpThreadMarker(threadId: string): number {
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 1, 0, -1)
       ON CONFLICT(thread_id) DO UPDATE SET marker = marker + 1`,
    ).run(threadId);
    return this.readThreadMarker(threadId);
  }

  readThreadMarker(threadId: string): number {
    const row = this.db.query("SELECT marker FROM thread_distill_state WHERE thread_id = ?").get(threadId) as { marker: number } | null;
    return row?.marker ?? 0;
  }

  advanceDistilledThrough(threadId: string, marker: number): void {
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, ?, ?, -1)
       ON CONFLICT(thread_id) DO UPDATE SET distilled_through = excluded.distilled_through`,
    ).run(threadId, marker, marker);
  }

  readThreadDistillState(threadId: string): ThreadDistillState {
    if (!this._hasDistilledThroughTurnColumn()) {
      const row = this.db.query("SELECT marker, distilled_through FROM thread_distill_state WHERE thread_id = ?").get(threadId) as { marker: number; distilled_through: number } | null;
      return row ? { ...row, distilled_through_turn: -1 } : { marker: 0, distilled_through: 0, distilled_through_turn: -1 };
    }
    const row = this.db.query("SELECT marker, distilled_through, distilled_through_turn FROM thread_distill_state WHERE thread_id = ?").get(threadId) as ThreadDistillState | null;
    return row ?? { marker: 0, distilled_through: 0, distilled_through_turn: -1 };
  }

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

  maxTurnIndex(threadId: string): number {
    const row = this.db
      .query("SELECT COALESCE(MAX(turn_index), 0) AS n FROM messages WHERE thread_id = ?")
      .get(threadId) as { n: number };
    return row.n;
  }

  advanceDistilledThroughTurn(threadId: string, turn: number): void {
    if (!this._hasDistilledThroughTurnColumn()) return;
    this.db.query(
      `INSERT INTO thread_distill_state (thread_id, marker, distilled_through, distilled_through_turn) VALUES (?, 0, 0, ?)
       ON CONFLICT(thread_id) DO UPDATE SET distilled_through_turn = excluded.distilled_through_turn`,
    ).run(threadId, turn);
  }

  private _distilledThroughTurnColumnPresent: boolean | null = null;
  private _hasDistilledThroughTurnColumn(): boolean {
    if (this._distilledThroughTurnColumnPresent !== null) {
      return this._distilledThroughTurnColumnPresent;
    }
    const cols = this.db.query("PRAGMA table_info(thread_distill_state)").all() as { name: string }[];
    this._distilledThroughTurnColumnPresent = cols.some((c) => c.name === "distilled_through_turn");
    return this._distilledThroughTurnColumnPresent;
  }

  private writeFactDerived(id: string, canonical: string, topics: string[]): void {
    this.db.query("INSERT INTO fact_fts (fact_id, canonical, topic) VALUES (?, ?, ?)")
      .run(id, canonical, topics.join(" "));
    const insTopic = this.db.query("INSERT INTO fact_topics (fact_id, topic) VALUES (?, ?)");
    for (const t of topics) insTopic.run(id, t);
  }

  pendingFactEmbeddings(modelId: string, limit: number): { id: string; fact: string }[] {
    return this.db.query(
      `SELECT d.id, d.fact FROM distilled_facts d
       LEFT JOIN fact_embeddings e ON e.fact_id = d.id AND e.model_id = ?
       WHERE e.fact_id IS NULL
       ORDER BY d.rowid LIMIT ?`,
    ).all(modelId, limit) as { id: string; fact: string }[];
  }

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

  deleteMessageDerived(messageId: string): void {
    this.db.query("DELETE FROM message_embeddings WHERE message_id = ?").run(messageId);
    this.db.query("DELETE FROM message_fts WHERE message_id = ?").run(messageId);
  }

  readFactVectors(modelId: string): { id: string; rowid: number; vector: Uint8Array; dims: number }[] {
    const rows = this.db.query(
      `SELECT e.fact_id AS id, d.rowid AS rowid, e.vector AS vector, e.dims AS dims
         FROM fact_embeddings e JOIN distilled_facts d ON d.id = e.fact_id
        WHERE e.model_id = ?`,
    ).all(modelId) as { id: string; rowid: number; vector: Uint8Array; dims: number }[];
    this.warnMixedModelOnce("fact_embeddings", modelId);
    return rows;
  }

  readMessageVectors(modelId: string): { id: string; rowid: number; vector: Uint8Array; dims: number }[] {
    const rows = this.db.query(
      `SELECT e.message_id AS id, m.rowid AS rowid, e.vector AS vector, e.dims AS dims
         FROM message_embeddings e JOIN messages m ON m.id = e.message_id
        WHERE e.model_id = ?`,
    ).all(modelId) as { id: string; rowid: number; vector: Uint8Array; dims: number }[];
    this.warnMixedModelOnce("message_embeddings", modelId);
    return rows;
  }

  private warnMixedModelOnce(table: "fact_embeddings" | "message_embeddings", modelId: string): void {
    if (this.mixedModelWarned.has(table)) return;
    const excluded = (this.db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE model_id != ?`).get(modelId) as { n: number }).n;
    if (excluded > 0) {
      this.mixedModelWarned.add(table);
      console.warn(`[embedding] excluding ${excluded} ${table} row(s) from a different model_id (mixed-model exclusion)`);
    }
  }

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

  private mirrorCommitted(threadId: string, payloads: readonly Record<string, unknown>[]): void {
    try {
      for (const payload of payloads) this.mirror(threadId, payload);
    } catch (err) {
      console.error(`[memory] mirror write failed for thread ${threadId}: ${(err as { code?: unknown }).code ?? "unknown error"}`);
    }
  }

  private mirror(threadId: string, payload: Record<string, unknown>): void {
    const fd = openSync(join(this.threadsDir, `${threadId}.jsonl`), "a+");
    try {
      appendFileSync(fd, `${endsInsideLine(fd) ? "\n" : ""}${JSON.stringify(payload)}\n`);
    } finally { closeSync(fd); }
  }
}

function endsInsideLine(fd: number): boolean {
  const { size } = fstatSync(fd);
  if (size === 0) return false;
  const last = Buffer.alloc(1);
  readSync(fd, last, 0, 1, size - 1);
  return last.toString("latin1") !== "\n";
}
