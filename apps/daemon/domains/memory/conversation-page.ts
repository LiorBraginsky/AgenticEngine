import type { Database } from "@agentic/kernel";
import { repliesWithTools } from "./action-records.js";
import { FORMAT } from "./erased-text.js";
import { PAGE_SECTIONS, type PageLine } from "./page-lines.js";
import { type DayMessage, LIVE_MESSAGE } from "./period-records.js";
import { REDACTION_MARKER } from "./schema.js";

export const FROM_OUTSIDE = "(an answer from an outside source, left out here)";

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

  threads(since: number): string[] {
    return (this.db.query("SELECT thread_id AS id FROM conversation_page UNION SELECT thread_id FROM messages WHERE created_at >= ?").all(since) as { id: string }[]).map((r) => r.id);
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
    if (this.db.query("SELECT 1 FROM conversation_page LIMIT 1").get() === null) return;
    this.db.transaction(() => {
      this.db.query("DELETE FROM conversation_page_lines").run();
      this.db.query("DELETE FROM conversation_page").run();
    })();
    this.textErased();
  }

  waiting(threadId: string, afterTurn: number, max = -1): { turn: number; role: string; chars: number }[] {
    return this.db
      .query("SELECT turn_index AS turn, role, length(content) AS chars FROM messages WHERE thread_id = ? AND turn_index > ? ORDER BY turn_index LIMIT ?")
      .all(threadId, afterTurn, max) as { turn: number; role: string; chars: number }[];
  }

  lastTurnBefore(threadId: string, at: number): number | null {
    return (this.db.query("SELECT MAX(turn_index) AS n FROM messages WHERE thread_id = ? AND created_at < ?").get(threadId, at) as { n: number | null }).n;
  }

  lastTurn(threadId: string): number | null {
    return (this.db.query("SELECT MAX(turn_index) AS n FROM messages WHERE thread_id = ?").get(threadId) as { n: number | null }).n;
  }

  messages(threadId: string, range: { afterTurn: number; throughTurn: number; since: number; max: number }): PageMessage[] {
    const messages = this.db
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
            AND m.turn_index NOT IN (SELECT value FROM json_each(?))
          ORDER BY m.turn_index LIMIT ?`,
      )
      .all(threadId, range.afterTurn, range.throughTurn, range.since, REDACTION_MARKER, JSON.stringify(this.askedToForget(threadId, range.afterTurn, range.throughTurn)), range.max) as PageMessage[];
    const outside = repliesWithTools(this.db, messages.filter((m) => m.role === "assistant").map((m) => m.id));
    return messages.map((m) => (outside.has(m.id) ? { ...m, text: FROM_OUTSIDE } : m));
  }

  private askedToForget(threadId: string, afterTurn: number, throughTurn: number): number[] {
    const answered = this.db
      .query(
        `SELECT reply.turn_index AS reply, asked.turn_index AS asked
           FROM messages reply
           JOIN action_records a ON a.message_id = reply.id AND a.kind = 'forgot' AND a.outcome = 'done'
           LEFT JOIN messages asked ON asked.thread_id = reply.thread_id AND asked.turn_index = reply.turn_index - 1 AND asked.role = 'user'
          WHERE reply.thread_id = ? AND reply.turn_index > ? AND reply.turn_index <= ?`,
      )
      .all(threadId, afterTurn, throughTurn + 1) as { reply: number; asked: number | null }[];
    const times = this.db.query("SELECT created_at AS at FROM memory_action_events WHERE thread_id = ? AND action = 'forget' AND outcome = 'applied'").all(threadId) as { at: number }[];
    const next = this.db.query(
      `SELECT m.turn_index AS turn, EXISTS (SELECT 1 FROM messages r WHERE r.thread_id = m.thread_id AND r.turn_index = m.turn_index + 1 AND r.role = 'assistant' AND r.session_id = m.session_id) AS answered
         FROM messages m WHERE m.thread_id = ? AND m.role = 'user' AND m.created_at >= ? ORDER BY m.turn_index LIMIT 1`,
    );
    const unanswered = times.flatMap(({ at }) => {
      const m = next.get(threadId, at) as { turn: number; answered: number } | null;
      return m === null || m.answered === 1 ? [] : [m.turn];
    });
    return [...answered.flatMap((r) => (r.asked === null ? [r.reply] : [r.reply, r.asked])), ...unanswered];
  }
}
