import type { ConversationAction } from "@agentic/contracts";
import { CONVERSATION_ACTIONS_MAX } from "@agentic/contracts";
import { normalizeFactText } from "./normalize-fact-text.js";
import { REDACTION_MARKER } from "./schema.js";
import { isUuidShaped, type MemoryStore } from "./store.js";
import { eventsByReply, type TailEntry } from "./turn-actions.js";
import type { RememberedFact } from "./memory-provider.js";
import { CHANGED_SUMMARY, readActionRecords, REPLACED_SUMMARY, type ActionRecordRow } from "./action-records.js";

export interface FeedRowRef {
  id: string;
  threadId: string;
  role: string;
  turnIndex: number;
  hidden: boolean;
}

export interface ReplyMemoryLookup {
  recalled?: ((messageId: string) => readonly string[] | undefined) | undefined;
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

const REMEMBER_ACTIONS = new Set(["remember", "reassert"]);
const isScrubbed = (text: string): boolean => text === REDACTION_MARKER || text.trim() === "";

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

function auditAction(ev: EventRow, tie: (ev: EventRow) => { id: string; fact: string } | undefined): ConversationAction[] {
  const kind = ev.action === "forget" ? "forgot" : "remembered";
  if (ev.outcome === "refused-duplicate" || ev.outcome === "refused-not_asked" || ev.outcome === "refused-switched_off") return [];
  if (ev.outcome !== "applied") return [{ kind, failed: true }];
  if (kind === "forgot") return [{ kind }];
  const fact = tie(ev);
  return [fact === undefined ? { kind } : { kind, text: fact.fact, fact_id: fact.id }];
}

const HTTP_LINK = /^https?:\/\/[^\s]+$/i;
const COUNT_MAX = 1000;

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
  if (kind === "forgot" || r.outcome !== "done") return { kind, ...status };
  if (r.link === null || !isUuidShaped(r.link)) return r.summary === REPLACED_SUMMARY ? { kind, gone: true } : { kind };
  const row = store.readFactById(r.link);
  if (row === null || !store.isFactLive(row, now) || row.fact.trim() === "") return { kind, gone: true };
  if (kind === "remembered") {
    const at = texts.indexOf(normalizeFactText(row.fact));
    if (at >= 0) texts.splice(at, 1);
    if (at < 0 || r.summary === CHANGED_SUMMARY) return { kind, text: row.fact, fact_id: row.id, changed: at < 0 ? "later" : "here" };
  }
  return { kind, text: row.fact, fact_id: row.id };
}
