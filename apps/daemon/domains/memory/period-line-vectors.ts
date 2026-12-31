import type { Database } from "@agentic/kernel";
import { cosine } from "./embedding/hybrid-ranker.js";
import { decodeVector } from "./embedding/vector-codec.js";
import type { PeriodLine } from "./period-records.js";

export const PERIOD_LINE_VECTORS_DDL = `
CREATE TABLE IF NOT EXISTS period_line_embeddings (
  record_id   TEXT NOT NULL,
  n           INTEGER NOT NULL,
  model_id    TEXT NOT NULL,
  dims        INTEGER NOT NULL,
  vector      BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (record_id, n)
);
CREATE TRIGGER IF NOT EXISTS period_line_embeddings_gone AFTER DELETE ON period_lines BEGIN
  DELETE FROM period_line_embeddings WHERE record_id = OLD.record_id AND n = OLD.n;
END;
`;

const ACTIONS_LAG_MS = 60 * 60_000;

const idOf = (recordId: string, n: number): string => `${recordId}:${n}`;

export class PeriodLineVectors {
  constructor(private readonly db: Database) {}

  pending(modelId: string, limit: number): { id: string; text: string }[] {
    const rows = this.db
      .query(
        `SELECT l.record_id AS recordId, l.n AS n, l.text AS text
           FROM period_lines l JOIN period_records r ON r.id = l.record_id
          WHERE r.kind <> 'month'
            AND NOT EXISTS (SELECT 1 FROM period_line_embeddings e WHERE e.record_id = l.record_id AND e.n = l.n AND e.model_id = ?)
          ORDER BY r.from_ms DESC, l.n LIMIT ?`,
      )
      .all(modelId, limit) as { recordId: string; n: number; text: string }[];
    return rows.map((r) => ({ id: idOf(r.recordId, r.n), text: r.text }));
  }

  save(id: string, modelId: string, dims: number, vector: Uint8Array, madeFrom: string): "written" | "skipped" {
    const at = id.lastIndexOf(":");
    const { changes } = this.db
      .query(
        `INSERT OR REPLACE INTO period_line_embeddings (record_id, n, model_id, dims, vector, created_at)
         SELECT record_id, n, ?, ?, ?, ? FROM period_lines WHERE record_id = ? AND n = ? AND text = ?`,
      )
      .run(modelId, dims, vector, Date.now(), id.slice(0, at), Number(id.slice(at + 1)), madeFrom);
    return changes > 0 ? "written" : "skipped";
  }

  any(modelId: string): boolean {
    return this.db.query("SELECT 1 FROM period_line_embeddings WHERE model_id = ? LIMIT 1").get(modelId) !== null;
  }

  nearInOwnWords(modelId: string, meanings: readonly Float32Array[], least: number): PeriodLine[] {
    const rows = this.db
      .query(
        `SELECT l.record_id AS recordId, l.text AS text, l.day AS day, e.vector AS vector, e.dims AS dims
           FROM period_line_embeddings e JOIN period_lines l ON l.record_id = e.record_id AND l.n = e.n
          WHERE e.model_id = ?`,
      )
      .all(modelId) as (PeriodLine & { recordId: string; vector: Uint8Array; dims: number })[];
    const own = new Map<string, boolean>();
    const inOwnWords = (recordId: string): boolean => {
      const known = own.get(recordId) ?? this.inOwnWords(recordId);
      own.set(recordId, known);
      return known;
    };
    return rows
      .map(({ recordId, text, day, vector, dims }) => {
        const meant = decodeVector(vector, dims);
        return { recordId, text, day, nearness: Math.max(...meanings.map((m) => cosine(m, meant))) };
      })
      .filter((l) => l.nearness >= least && inOwnWords(l.recordId))
      .sort((a, b) => b.nearness - a.nearness || b.day.localeCompare(a.day))
      .map(({ text, day }) => ({ text, day }));
  }

  inOwnWords(recordId: string): boolean {
    return this.db
      .query(
        `SELECT 1 FROM period_records r
          WHERE r.id = ? AND (r.own_words = 1 OR NOT EXISTS (
            SELECT 1 FROM action_records a
              JOIN messages m ON m.id = a.message_id AND m.created_at >= r.from_ms AND m.created_at < r.to_ms
             WHERE a.created_at >= r.from_ms AND a.created_at < r.to_ms + ? AND a.kind IN ('connector','tool')))`,
      )
      .get(recordId, ACTIONS_LAG_MS) !== null;
  }
}
