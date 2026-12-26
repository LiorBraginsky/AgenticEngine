import type { Database } from "@agentic/kernel";
import { FROM_OUTSIDE, repliesWithTools } from "./action-records.js";
import { FORMAT } from "./erased-text.js";
import { PERIOD_LINE_VECTORS_DDL, PeriodLineVectors } from "./period-line-vectors.js";
import { REDACTION_MARKER } from "./schema.js";

const PERIOD_RECORDS_DDL = `
CREATE TABLE IF NOT EXISTS period_records (
  id       TEXT PRIMARY KEY,
  kind     TEXT NOT NULL CHECK (kind IN ('day','week','month')),
  label    TEXT NOT NULL,                     -- 2026-12-23 | 2026-W52 | 2026-12; text only, not unique
  from_ms  INTEGER NOT NULL,
  to_ms    INTEGER NOT NULL,
  tz       TEXT NOT NULL,
  model    TEXT NOT NULL,
  made_at  INTEGER NOT NULL,
  own_words INTEGER NOT NULL DEFAULT 0       -- 1: made without the text of replies that used a tool or connector
);
CREATE INDEX IF NOT EXISTS idx_period_records_kind ON period_records(kind, from_ms);

CREATE TABLE IF NOT EXISTS period_lines (
  record_id   TEXT NOT NULL,
  n           INTEGER NOT NULL,
  text        TEXT NOT NULL,
  day         TEXT NOT NULL,                  -- the source day (2026-12-23), copied by code, never by a model
  PRIMARY KEY (record_id, n)
);
CREATE INDEX IF NOT EXISTS idx_period_lines_day ON period_lines(day);
${PERIOD_LINE_VECTORS_DDL}`;

function ensureOwnWordsColumn(db: Database): void {
  const cols = db.query("PRAGMA table_info(period_records)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "own_words")) db.exec("ALTER TABLE period_records ADD COLUMN own_words INTEGER NOT NULL DEFAULT 0;");
}

export type PeriodKind = "day" | "week" | "month";

export interface PeriodLine {
  text: string;
  day: string;
}

export interface PeriodRecordInput {
  kind: PeriodKind;
  label: string;
  fromMs: number;
  toMs: number;
  tz: string;
  model: string;
  ownWords?: boolean;
  lines: readonly PeriodLine[];
}

export interface StoredPeriod extends Pick<PeriodRecordInput, "kind" | "label" | "fromMs" | "toMs" | "tz"> {
  id: string;
  order: number;
}

export interface FoundPeriodLine extends PeriodLine {
  recordId: string;
  kind: PeriodKind;
  label: string;
}

export interface DayMessage {
  id: string;
  at: number;
  role: "user" | "assistant";
  text: string;
}

export const LIVE_MESSAGE = `m.role IN ('user','assistant') AND m.content <> ?
  AND NOT EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')
  AND NOT EXISTS (SELECT 1 FROM quarantine_markers q WHERE q.target_id = m.id)`;

export class PeriodRecords {
  readonly vectors: PeriodLineVectors;
  private savedListener: (() => void) | undefined;

  private constructor(private readonly db: Database) {
    this.vectors = new PeriodLineVectors(db);
  }

  onSaved(listener: () => void): void {
    this.savedListener = listener;
  }

  static open(db: Database): PeriodRecords | null {
    try {
      const ready = db.transaction(() => {
        const { user_version: format } = db.query("PRAGMA user_version").get() as { user_version: number };
        if (format > FORMAT) return false;
        db.exec(PERIOD_RECORDS_DDL);
        ensureOwnWordsColumn(db);
        return true;
      })();
      if (ready) return new PeriodRecords(db);
      console.error("[memory] period records are off: a newer Engine wrote this database");
    } catch (err) {
      console.error(`[memory] period records are off until the next start: ${(err as { code?: unknown }).code ?? "unknown error"}`);
    }
    return null;
  }

  save(record: PeriodRecordInput, now: number, replaces: readonly string[] = []): string {
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO period_records (id, kind, label, from_ms, to_ms, tz, model, made_at, own_words) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, record.kind, record.label, record.fromMs, record.toMs, record.tz, record.model, now, record.ownWords ? 1 : 0);
      const insertLine = this.db.query("INSERT INTO period_lines (record_id, n, text, day) VALUES (?, ?, ?, ?)");
      record.lines.forEach((line, i) => insertLine.run(id, i + 1, line.text, line.day));
      for (const old of replaces) {
        this.db.query("DELETE FROM period_lines WHERE record_id = ?").run(old);
        this.db.query("DELETE FROM period_records WHERE id = ?").run(old);
      }
    })();
    this.savedListener?.();
    return id;
  }

  allOf(kind: PeriodKind): StoredPeriod[] {
    return this.db.query("SELECT id, kind, label, from_ms AS fromMs, to_ms AS toMs, tz, rowid AS 'order' FROM period_records WHERE kind = ? ORDER BY from_ms, rowid").all(kind) as StoredPeriod[];
  }

  linesIn(recordId: string): PeriodLine[] {
    return this.db.query("SELECT text, day FROM period_lines WHERE record_id = ? ORDER BY n").all(recordId) as PeriodLine[];
  }

  linesOfDay(day: string): FoundPeriodLine[] {
    return this.linesBetween(day, day);
  }

  linesBetween(firstDay: string, lastDay: string): FoundPeriodLine[] {
    return this.db
      .query(
        `SELECT l.record_id AS recordId, r.kind AS kind, r.label AS label, l.text AS text, l.day AS day
           FROM period_lines l JOIN period_records r ON r.id = l.record_id
          WHERE l.day BETWEEN ? AND ?
          ORDER BY l.day, r.from_ms, r.made_at, r.rowid, l.n`,
      )
      .all(firstDay, lastDay) as FoundPeriodLine[];
  }

  labelsOf(kind: PeriodKind): Set<string> {
    const rows = this.db.query("SELECT DISTINCT label FROM period_records WHERE kind = ?").all(kind) as { label: string }[];
    return new Set(rows.map((r) => r.label));
  }

  endAt(now: number): void {
    this.db.query("UPDATE period_records SET to_ms = ? WHERE from_ms <= ? AND to_ms > ?").run(now, now, now);
  }

  builtThrough(now: number): number | undefined {
    const row = this.db.query("SELECT MAX(to_ms) AS at FROM period_records WHERE to_ms <= ?").get(now) as { at: number | null };
    return row.at ?? undefined;
  }

  lastMessageAt(): number | undefined {
    const row = this.db.query("SELECT MAX(created_at) AS at FROM messages").get() as { at: number | null };
    return row.at ?? undefined;
  }

  firstMessageAt(fromMs: number): number | undefined {
    const row = this.db.query(`SELECT MIN(m.created_at) AS at FROM messages m WHERE m.created_at >= ? AND ${LIVE_MESSAGE}`).get(fromMs, REDACTION_MARKER) as { at: number | null };
    return row.at ?? undefined;
  }

  messagesWithoutOutsideText(fromMs: number, toMs: number): DayMessage[] {
    const messages = this.messagesBetween(fromMs, toMs);
    const before = this.lastReplyBefore(fromMs);
    const replies = [...(before === undefined ? [] : [before]), ...messages.filter((m) => m.role === "assistant").map((m) => m.id)];
    const withTools = repliesWithTools(this.db, replies);
    const outside = new Set(replies.filter((id, i) => withTools.has(id) || (i > 0 && withTools.has(replies[i - 1]!))));
    return messages.map((m) => (outside.has(m.id) ? { ...m, text: FROM_OUTSIDE } : m));
  }

  private lastReplyBefore(ms: number): string | undefined {
    const row = this.db
      .query(`SELECT m.id AS id FROM messages m WHERE m.role = 'assistant' AND m.created_at < ? AND ${LIVE_MESSAGE} ORDER BY m.created_at DESC, m.turn_index DESC, m.rowid DESC LIMIT 1`)
      .get(ms, REDACTION_MARKER) as { id: string } | null;
    return row?.id;
  }

  messagesBetween(fromMs: number, toMs: number): DayMessage[] {
    return this.db
      .query(
        `SELECT m.id AS id, m.created_at AS at, m.role AS role,
                COALESCE(
                  (SELECT x.replacement_content FROM mutations x
                    WHERE x.target_message_id = m.id AND x.kind = 'correction'
                    ORDER BY x.authored_by = 'human' DESC, x.created_at DESC LIMIT 1),
                  m.content) AS text
           FROM messages m
          WHERE m.created_at >= ? AND m.created_at < ? AND ${LIVE_MESSAGE}
          ORDER BY m.created_at, m.turn_index, m.rowid`,
      )
      .all(fromMs, toMs, REDACTION_MARKER) as DayMessage[];
  }
}
