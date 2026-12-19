/**
 * feed-actions.ts — what Engine did for each reply of a conversation-feed page.
 *
 * Built from the app's own records, never from the model's words. A reply with action records
 * (action-records.ts, written at the end of its turn) is read from them: they survive a restart.
 * A recalled or remembered record names its fact by id only; the text is read live: a fact that
 * is gone, or (for a remember) whose text is no longer one of the turn's audited remember texts,
 * is counted without text. A connector or tool record shows its place and summary, and its link
 * only when it is an http(s) URL. An older reply without records falls back to the derivation
 * below:
 *   - remembered / forgot: the durable memory_action_events audit, tied to a reply by the one
 *     rule in turn-actions.ts (eventsByReply), so they survive a daemon restart (as a count);
 *   - recalled: the facts the model marked as used, kept in RAM per reply id (RecalledFactLog);
 *     absent after a restart;
 *   - a remember's fact id: only the id the reply's own remember call returned, kept in RAM per
 *     reply id (RememberedFactLog); absent after a restart or once evicted.
 * No action carries the text of a fact that is not live in memory now: a recalled fact that is
 * gone is left out; a forget and a failed action never carry text; a remember carries its fact's
 * text and id (for Undo) only while the fact its own call made is live with the text remembered
 * (see rememberTie), otherwise it is counted without text. A refused duplicate remember changed
 * nothing and is left out. Read-only. Fact texts are never logged.
 */
import type { ConversationAction } from "@agentic/contracts";
import { CONVERSATION_ACTIONS_MAX } from "@agentic/contracts";
import { normalizeFactText } from "./normalize-fact-text.js";
import { REDACTION_MARKER } from "./schema.js";
import { isUuidShaped, type MemoryStore } from "./store.js";
import { eventsByReply, type TailEntry } from "./turn-actions.js";
import type { RememberedFact } from "./memory-provider.js";
import { readActionRecords, type ActionRecordRow } from "./action-records.js";

/** A message of the page, with where it sits in its thread. */
export interface FeedRowRef {
  id: string;
  threadId: string;
  role: string;
  turnIndex: number;
  /** Forgotten (its own tombstone or its thread's): it carries no actions. */
  hidden: boolean;
}

/** What the daemon keeps in RAM about each reply, by reply message id (ThreadLifecycle). */
export interface ReplyMemoryLookup {
  /** The ids of the facts a reply drew on. */
  recalled?: ((messageId: string) => readonly string[] | undefined) | undefined;
  /** The facts a reply's own remember calls created or replaced (port's id + text asked for). */
  remembered?: ((messageId: string) => readonly RememberedFact[] | undefined) | undefined;
}

interface SlotRow {
  id: string;
  role: "user" | "assistant";
  session_id: string;
  created_at: number;
  turn_index: number;
}

interface EventRow {
  id: string;
  action: string;
  outcome: string;
  fact_text: string;
  created_at: number;
}

/** The actions of each visible reply on the page, by message id; replies with none are absent. */
export function feedActions(store: MemoryStore, page: readonly FeedRowRef[], lookup: ReplyMemoryLookup = {}): Map<string, ConversationAction[]> {
  const out = new Map<string, ConversationAction[]>();
  const replies = page.filter((r) => r.role === "assistant" && !r.hidden);
  const byThread = new Map<string, FeedRowRef[]>();
  for (const r of replies) byThread.set(r.threadId, [...(byThread.get(r.threadId) ?? []), r]);
  const recorded = readActionRecords(store.rawDb(), replies.map((r) => r.id));
  for (const [threadId, rows] of byThread) {
    const audited = auditedByReply(store, threadId, rows);
    for (const r of rows) {
      const records = recorded.get(r.id);
      if (records !== undefined) {
        const list = recordActions(store, records, audited.get(r.id) ?? []);
        if (list.length > 0) out.set(r.id, list.slice(0, CONVERSATION_ACTIONS_MAX));
        continue;
      }
      const tie = rememberTie(store, lookup.remembered?.(r.id));
      const list = [...recalledActions(store, lookup.recalled?.(r.id)), ...(audited.get(r.id) ?? []).flatMap((ev) => auditAction(ev, tie))];
      if (list.length > 0) out.set(r.id, list.slice(0, CONVERSATION_ACTIONS_MAX));
    }
  }
  return out;
}

/**
 * The audit events of the page's replies of one thread. The slots read are those replies' turns
 * plus the two messages before the first one (its user message and one more): an event landing
 * on that extra first slot belongs to an older turn and is left out (tailComplete false).
 */
function auditedByReply(store: MemoryStore, threadId: string, rows: readonly FeedRowRef[]): Map<string, EventRow[]> {
  const db = store.rawDb();
  const first = Math.min(...rows.map((r) => r.turnIndex));
  const last = Math.max(...rows.map((r) => r.turnIndex));
  const cols = "id, role, session_id, created_at, turn_index";
  const before = (db
    .query(`SELECT ${cols} FROM messages WHERE thread_id = ? AND turn_index < ? ORDER BY turn_index DESC LIMIT 2`)
    .all(threadId, first) as SlotRow[]).reverse();
  const span = db
    .query(`SELECT ${cols} FROM messages WHERE thread_id = ? AND turn_index BETWEEN ? AND ? ORDER BY turn_index`)
    .all(threadId, first, last) as SlotRow[];
  const slots = [...before, ...span];
  const head = slots[0];
  const tail = slots[slots.length - 1];
  if (head === undefined || tail === undefined) return new Map();
  const tailComplete = before.length < 2;
  const events = db
    .query(
      "SELECT id, action, outcome, fact_text, created_at FROM memory_action_events WHERE thread_id = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at ASC, rowid ASC",
    )
    .all(threadId, tailComplete ? 0 : head.created_at, tail.created_at) as EventRow[];
  const entries: TailEntry[] = slots.map((s) => ({ id: s.id, sessionId: s.session_id, createdAt: s.created_at, message: { role: s.role, content: "" } }));
  return eventsByReply(entries, events, tailComplete);
}

/** The audit actions that add a fact (a re-assertion is a remember of a forgotten text). */
const REMEMBER_ACTIONS = new Set(["remember", "reassert"]);
const isScrubbed = (text: string): boolean => text === REDACTION_MARKER || text.trim() === "";

/**
 * The live fact an applied remember event of this reply made, if that is certain; undefined
 * otherwise. The id comes only from the reply's RAM record of what its own remember calls
 * returned (`made`), never from matching texts in memory: an entry is taken for the event of
 * the same text (each entry once, in call order), and it names the fact only while that fact is
 * live and its current text still equals the text remembered. Without it the line shows no text
 * and no Undo: an Undo must never delete another turn's fact.
 */
function rememberTie(store: MemoryStore, made: readonly RememberedFact[] | undefined): (ev: EventRow) => { id: string; fact: string } | undefined {
  const left = [...(made ?? [])];
  const now = Date.now();
  return (ev) => {
    if (!REMEMBER_ACTIONS.has(ev.action) || isScrubbed(ev.fact_text)) return undefined;
    const norm = normalizeFactText(ev.fact_text);
    const at = left.findIndex((m) => normalizeFactText(m.text) === norm);
    if (at < 0) return undefined;
    const [m] = left.splice(at, 1);
    if (m === undefined || !isUuidShaped(m.factId)) return undefined;
    const row = store.readFactById(m.factId);
    if (row === null || !store.isFactLive(row, now) || row.fact.trim() === "" || normalizeFactText(row.fact) !== norm) return undefined;
    return { id: row.id, fact: row.fact };
  };
}

function recalledActions(store: MemoryStore, ids: readonly string[] | undefined): ConversationAction[] {
  const out: ConversationAction[] = [];
  const now = Date.now();
  for (const id of ids ?? []) {
    const row = store.readFactById(id);
    if (row !== null && store.isFactLive(row, now) && row.fact.trim() !== "") out.push({ kind: "recalled", text: row.fact, ...(isUuidShaped(row.id) ? { fact_id: row.id } : {}) });
  }
  return out;
}

/** The action an audit event shows; none for a refused duplicate remember (it changed nothing). */
function auditAction(ev: EventRow, tie: (ev: EventRow) => { id: string; fact: string } | undefined): ConversationAction[] {
  const kind = ev.action === "forget" ? "forgot" : "remembered";
  if (ev.outcome === "refused-duplicate") return [];
  if (ev.outcome !== "applied") return [{ kind, failed: true }];
  if (kind === "forgot") return [{ kind }];
  const fact = tie(ev);
  return [fact === undefined ? { kind } : { kind, text: fact.fact, fact_id: fact.id }];
}

const HTTP_LINK = /^https?:\/\/[^\s]+$/i;
const COUNT_MAX = 1000;

/**
 * A reply's actions from its records. A remembered record keeps its fact's text and id (Undo)
 * only while that fact is live and its text equals the text of one applied remember event of the
 * same turn (each event once): the id is the record's own, never found by text.
 */
function recordActions(store: MemoryStore, records: readonly ActionRecordRow[], events: readonly EventRow[]): ConversationAction[] {
  const now = Date.now();
  const texts = events.filter((e) => REMEMBER_ACTIONS.has(e.action) && e.outcome === "applied" && !isScrubbed(e.fact_text)).map((e) => normalizeFactText(e.fact_text));
  const out: ConversationAction[] = [];
  for (const r of records) {
    const status = r.outcome === "failed" ? { failed: true as const } : r.outcome === "needs_approval" ? { waiting: true as const } : {};
    const count = Math.min(Math.max(1, Math.trunc(r.count)), COUNT_MAX);
    if (r.kind === "connector" || r.kind === "tool") {
      const link = r.link !== null && HTTP_LINK.test(r.link) && URL.canParse(r.link) ? r.link : undefined;
      out.push({ kind: r.kind, place: r.place, summary: r.summary, ...status, ...(link ? { link } : {}), ...(count > 1 ? { count } : {}) });
      continue;
    }
    if (r.kind !== "recalled" && r.kind !== "remembered" && r.kind !== "forgot") continue;
    for (let i = 0; i < count; i++) out.push(memoryAction(store, r, status, texts, now));
  }
  return out;
}

function memoryAction(store: MemoryStore, r: ActionRecordRow, status: { failed?: true; waiting?: true }, texts: string[], now: number): ConversationAction {
  const kind = r.kind as "recalled" | "remembered" | "forgot";
  if (kind === "forgot" || r.outcome !== "done" || r.link === null || !isUuidShaped(r.link)) return { kind, ...status };
  const row = store.readFactById(r.link);
  if (row === null || !store.isFactLive(row, now) || row.fact.trim() === "") return { kind };
  if (kind === "remembered") {
    const at = texts.indexOf(normalizeFactText(row.fact));
    if (at < 0) return { kind };
    texts.splice(at, 1);
  }
  return { kind, text: row.fact, fact_id: row.id };
}
