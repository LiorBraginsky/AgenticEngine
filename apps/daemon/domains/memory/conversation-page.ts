import type { Database } from "@agentic/kernel";
import { FORMAT } from "./erased-text.js";
import { PAGE_SECTIONS, type PageLine } from "./page-lines.js";
import { type DayMessage, LIVE_MESSAGE } from "./period-records.js";
import { REDACTION_MARKER } from "./schema.js";

const CONVERSATION_PAGE_DDL = `
CREATE TABLE IF NOT EXISTS conversation_page (
  thread_id    TEXT PRIMARY KEY,
  through_turn INTEGER NOT NULL,
  model        TEXT NOT NULL,
  made_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_page_lines (
  id         TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL,
  section    TEXT NOT NULL CHECK (section IN ('topic','decided','open','details','earlier')),
  n          INTEGER NOT NULL,
  text       TEXT NOT NULL,
  message_id TEXT NOT NULL,
  day        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_page_lines_thread ON conversation_page_lines(thread_id, section, n);
CREATE TABLE IF NOT EXISTS conversation_page_skips (
  message_id TEXT PRIMARY KEY
);
`;

export interface ConversationPage {
  throughTurn: number;
  lines: PageLine[];
}

export interface PageMessage extends DayMessage {
  id: string;
  turn: number;
}

export class ConversationPages {
  private constructor(
    private readonly db: Database,
    private readonly textErased: () => void,
  ) {}

  static open(db: Database, textErased: () => void): ConversationPages | null {
    try {
      const ready = db.transaction(() => {
        const { user_version: format } = db.query("PRAGMA user_version").get() as { user_version: number };
        if (format > FORMAT) return false;
        db.exec(CONVERSATION_PAGE_DDL);
        return true;
      })();
      if (ready) return new ConversationPages(db, textErased);
      console.error("[memory] the conversation page is off: a newer Engine wrote this database");
    } catch (err) {
      console.error(`[memory] the conversation page is off until the next start: ${(err as { code?: unknown }).code ?? "unknown error"}`);
    }
    return null;
  }

  read(threadId: string): ConversationPage | undefined {
    const row = this.db.query("SELECT through_turn AS throughTurn FROM conversation_page WHERE thread_id = ?").get(threadId) as { throughTurn: number } | null;
    if (row === null) return undefined;
    const lines = this.db
      .query(
        `SELECT l.id AS id, l.section AS section, l.text AS text, l.message_id AS messageId, l.day AS day
           FROM conversation_page_lines l
           JOIN conversation_page p ON p.thread_id = l.thread_id
           JOIN messages m ON m.id = l.message_id
          WHERE l.thread_id = ? AND ${LIVE_MESSAGE}
            AND NOT EXISTS (SELECT 1 FROM mutations c WHERE c.target_message_id = m.id AND c.kind = 'correction' AND c.created_at >= p.made_at)
          ORDER BY l.n`,
      )
      .all(threadId, REDACTION_MARKER) as PageLine[];
    return { throughTurn: row.throughTurn, lines: PAGE_SECTIONS.flatMap((section) => lines.filter((l) => l.section === section)) };
  }

  save(threadId: string, page: ConversationPage, model: string, now: number): void {
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO conversation_page (thread_id, through_turn, model, made_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(thread_id) DO UPDATE SET through_turn = excluded.through_turn, model = excluded.model, made_at = excluded.made_at`,
        )
        .run(threadId, page.throughTurn, model, now);
      this.db.query("DELETE FROM conversation_page_lines WHERE thread_id = ?").run(threadId);
      const insert = this.db.query("INSERT INTO conversation_page_lines (id, thread_id, section, n, text, message_id, day) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const section of PAGE_SECTIONS) {
        page.lines.filter((l) => l.section === section).forEach((l, i) => insert.run(l.id, threadId, section, i + 1, l.text, l.messageId, l.day));
      }
    })();
  }

  removeLines(ids: readonly string[]): number {
    const remove = this.db.query("DELETE FROM conversation_page_lines WHERE id = ? RETURNING id");
    const removed = this.db.transaction(() => ids.reduce((n, id) => n + remove.all(id).length, 0))();
    if (removed > 0) this.textErased();
    return removed;
  }

  skipMessages(ids: readonly string[]): void {
    const skip = this.db.query("INSERT OR IGNORE INTO conversation_page_skips (message_id) VALUES (?)");
    const remove = this.db.query("DELETE FROM conversation_page_lines WHERE message_id = ? RETURNING id");
    const removed = this.db.transaction(() =>
      ids.reduce((n, id) => {
        skip.run(id);
        return n + remove.all(id).length;
      }, 0),
    )();
    if (removed > 0) this.textErased();
  }

  clear(): void {
    this.db.transaction(() => {
      this.db.query("DELETE FROM conversation_page_lines").run();
      this.db.query("DELETE FROM conversation_page").run();
    })();
    this.textErased();
  }

  lastTurn(threadId: string): number | null {
    return (this.db.query("SELECT MAX(turn_index) AS n FROM messages WHERE thread_id = ?").get(threadId) as { n: number | null }).n;
  }

  messages(threadId: string, range: { afterTurn: number; throughTurn: number; since: number; max: number }): PageMessage[] {
    return this.db
      .query(
        `SELECT m.id AS id, m.turn_index AS turn, m.created_at AS at, m.role AS role,
                COALESCE(
                  (SELECT x.replacement_content FROM mutations x
                    WHERE x.target_message_id = m.id AND x.kind = 'correction'
                    ORDER BY x.authored_by = 'human' DESC, x.created_at DESC LIMIT 1),
                  m.content) AS text
           FROM messages m
          WHERE m.thread_id = ? AND m.turn_index > ? AND m.turn_index <= ? AND m.created_at >= ? AND ${LIVE_MESSAGE}
            AND NOT EXISTS (SELECT 1 FROM conversation_page_skips s WHERE s.message_id = m.id)
          ORDER BY m.turn_index LIMIT ?`,
      )
      .all(threadId, range.afterTurn, range.throughTurn, range.since, REDACTION_MARKER, range.max) as PageMessage[];
  }
}
