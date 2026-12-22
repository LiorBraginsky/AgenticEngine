import { REDACTION_MARKER } from "./schema.js";
import type { ConversationReply } from "@agentic/contracts";
import type { MemoryStore } from "./store.js";
import { feedActions, type ReplyMemoryLookup } from "./feed-actions.js";

interface Position {
  createdAt: number;
  rowid: number;
}

const CURSOR_TEXT = /^([0-9]{1,15}):([0-9]{1,18})$/;

export function encodeCursor(p: Position): string {
  return Buffer.from(`${p.createdAt}:${p.rowid}`, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): Position | undefined {
  const m = CURSOR_TEXT.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!m) return undefined;
  const p = { createdAt: Number(m[1]), rowid: Number(m[2]) };
  if (!Number.isSafeInteger(p.createdAt) || !Number.isSafeInteger(p.rowid)) return undefined;
  return encodeCursor(p) === cursor ? p : undefined;
}

interface Row {
  rid: number;
  id: string;
  thread_id: string;
  turn_index: number;
  role: string;
  content: string;
  created_at: number;
  hidden: number;
  correction: string | null;
  input: string | null;
}

export function readConversationPage(store: MemoryStore, limit: number, before?: Position, lookup?: ReplyMemoryLookup): ConversationReply {
  const where = before ? "WHERE (m.created_at, m.rowid) < (?, ?)" : "";
  const args = before ? [before.createdAt, before.rowid, limit + 1] : [limit + 1];
  const rows = store
    .rawDb()
    .query(
      `SELECT m.rowid AS rid, m.id AS id, m.thread_id AS thread_id, m.turn_index AS turn_index, m.role AS role, m.content AS content, m.created_at AS created_at, m.input AS input,
              (t.status = 'forgotten'
                OR EXISTS (SELECT 1 FROM mutations x WHERE x.target_message_id = m.id AND x.kind = 'tombstone')) AS hidden,
              COALESCE(
                (SELECT replacement_content FROM mutations
                   WHERE target_message_id = m.id AND kind = 'correction' AND authored_by = 'human'
                   ORDER BY created_at DESC LIMIT 1),
                (SELECT replacement_content FROM mutations
                   WHERE target_message_id = m.id AND kind = 'correction'
                   ORDER BY created_at DESC LIMIT 1)
              ) AS correction
         FROM messages m
         LEFT JOIN threads t ON t.thread_id = m.thread_id
         ${where}
        ORDER BY m.created_at DESC, m.rowid DESC
        LIMIT ?`,
    )
    .all(...args) as Row[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const actions = feedActions(
    store,
    page.map((r) => ({ id: r.id, threadId: r.thread_id, role: r.role, turnIndex: r.turn_index, hidden: Boolean(r.hidden) })),
    lookup,
  );
  return {
    messages: page.map((r) => {
      const acts = actions.get(r.id);
      return {
        id: r.id,
        role: r.role,
        content: r.hidden ? REDACTION_MARKER : (r.correction ?? r.content),
        created_at: r.created_at,
        ...(acts ? { actions: acts } : {}),
        ...(r.role === "user" && !r.hidden && (r.input === "voice" || r.input === "text") ? { input: r.input } : {}),
      };
    }),
    next_before: rows.length > limit && last ? encodeCursor({ createdAt: last.created_at, rowid: last.rid }) : null,
  };
}
