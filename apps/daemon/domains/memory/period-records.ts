import type { Database } from "@agentic/kernel";
import { FORMAT } from "./erased-text.js";

const PERIOD_RECORDS_DDL = `
CREATE TABLE IF NOT EXISTS period_records (
  id       TEXT PRIMARY KEY,
  kind     TEXT NOT NULL CHECK (kind IN ('day','week','month')),
  label    TEXT NOT NULL,                     -- 2026-12-23 | 2026-W52 | 2026-12; text only, not unique
  from_ms  INTEGER NOT NULL,
  to_ms    INTEGER NOT NULL,
  tz       TEXT NOT NULL,
  model    TEXT NOT NULL,
  made_at  INTEGER NOT NULL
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
`;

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
  lines: readonly PeriodLine[];
}

export interface FoundPeriodLine extends PeriodLine {
  recordId: string;
  kind: PeriodKind;
  label: string;
}

export class PeriodRecords {
  private constructor(private readonly db: Database) {}

  static open(db: Database): PeriodRecords | null {
    try {
      const ready = db.transaction(() => {
        const { user_version: format } = db.query("PRAGMA user_version").get() as { user_version: number };
        if (format > FORMAT) return false;
        db.exec(PERIOD_RECORDS_DDL);
        return true;
      })();
      if (ready) return new PeriodRecords(db);
      console.error("[memory] period records are off: a newer Engine wrote this database");
    } catch (err) {
      console.error(`[memory] period records are off until the next start: ${(err as { code?: unknown }).code ?? "unknown error"}`);
    }
    return null;
  }

  save(record: PeriodRecordInput, now: number): string {
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO period_records (id, kind, label, from_ms, to_ms, tz, model, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, record.kind, record.label, record.fromMs, record.toMs, record.tz, record.model, now);
      const insertLine = this.db.query("INSERT INTO period_lines (record_id, n, text, day) VALUES (?, ?, ?, ?)");
      record.lines.forEach((line, i) => insertLine.run(id, i + 1, line.text, line.day));
    })();
    return id;
  }

  linesOfDay(day: string): FoundPeriodLine[] {
    return this.db
      .query(
        `SELECT l.record_id AS recordId, r.kind AS kind, r.label AS label, l.text AS text, l.day AS day
           FROM period_lines l JOIN period_records r ON r.id = l.record_id
          WHERE l.day = ?
          ORDER BY r.from_ms, r.made_at, r.rowid, l.n`,
      )
      .all(day) as FoundPeriodLine[];
  }
}
