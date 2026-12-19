/**
 * action-records.ts — Engine's actions under a reply, kept as short records (ADR-0025).
 *
 * The app writes them at the end of a turn (ThreadLifecycle.endTurn) from the real calls only:
 * the facts the model marked (recalled), the remember / forget calls, the connector and tool calls.
 * A record holds a kind, a short place ("Memory", a connector's display name), a one-line summary
 * the APP wrote, an outcome, an optional link (a fact id, or an http(s) URL from a trusted field)
 * and a count. Never tool arguments, results, page text, tokens, prompts, model text or a fact's
 * text: the feed reads a fact's text live from its id (feed-actions.ts), so a forgotten fact's
 * text survives nowhere here. Kept RETENTION_DAYS, then deleted; erased with their turn
 * (WriteGate forget). Not mirrored to the JSONL files. Nothing here is logged.
 */
import type { Database } from "@agentic/kernel";
import { ACTION_PLACE_MAX, ACTION_SUMMARY_MAX } from "@agentic/contracts";
import type { TurnAction, TurnActionOutcome } from "./memory-provider.js";
import type { TurnSlot } from "./turn-actions.js";
import type { MemoryStore } from "./store.js";

/** How long a record is kept. */
export const ACTION_RECORD_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ActionRecordKind = "recalled" | "remembered" | "forgot" | "connector" | "tool";
export type MessageInput = "voice" | "text";

/** One record as written: what, where, how it ended, and its link when it has one. */
export interface ActionRecordInput {
  kind: ActionRecordKind;
  place: string;
  summary: string;
  outcome: TurnActionOutcome;
  link?: string;
}

/** One stored record. */
export interface ActionRecordRow {
  id: string;
  message_id: string;
  created_at: number;
  kind: ActionRecordKind;
  place: string;
  summary: string;
  outcome: TurnActionOutcome;
  link: string | null;
  count: number;
}

export const MEMORY_PLACE = "Memory";
const RECALLED_SUMMARY = "Recalled a fact";

/** A store made before records: messages gain the nullable `input` column (old rows stay NULL). */
export function ensureMessageInputColumn(db: Database): void {
  const cols = db.query("PRAGMA table_info(messages)").all() as { name: string }[];
  if (cols.some((c) => c.name === "input")) return;
  db.exec("ALTER TABLE messages ADD COLUMN input TEXT;");
}

/**
 * What never stays in a place or summary: C0 / DEL / C1 controls, line and paragraph separators,
 * bidi marks, embeddings, overrides and isolates, and zero-width characters (a remote connector
 * name could use them to hide or reorder text). Each becomes a space.
 */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\u200b-\u200d\ufeff]+/g;

/**
 * One line, no control or invisible characters, whitespace runs collapsed, at most `max` UTF-16
 * units (the contract's bound), cut on a code-point boundary: never half a surrogate pair.
 */
export function capped(text: string, max: number): string {
  const flat = text.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  let cut = "";
  for (const point of flat) {
    if (cut.length + point.length > max - 1) break;
    cut += point;
  }
  return `${cut.trimEnd()}…`;
}

/**
 * The records of one reply, in call order: the recalled facts first (each once), then one per
 * labelled tool call. A tool call without a label is not shown (a refused duplicate remember).
 * Identical connector / tool records (kind, place, summary, outcome, no link) fold into one with
 * a count; a memory record never folds (each names its own fact, or is counted on its own).
 */
export function turnRecords(recalled: readonly string[] | undefined, actions: readonly TurnAction[] | undefined): (ActionRecordInput & { count: number })[] {
  const out: (ActionRecordInput & { count: number })[] = [];
  for (const id of new Set(recalled ?? [])) out.push({ kind: "recalled", place: MEMORY_PLACE, summary: RECALLED_SUMMARY, outcome: "done", link: id, count: 1 });
  for (const a of actions ?? []) {
    const l = a.label;
    if (l === undefined) continue;
    const rec = { kind: l.kind, place: capped(l.place, ACTION_PLACE_MAX), summary: capped(l.summary, ACTION_SUMMARY_MAX), outcome: a.outcome, ...(l.factId === undefined ? {} : { link: l.factId }) };
    if (rec.place === "" || rec.summary === "") continue;
    const foldable = (rec.kind === "connector" || rec.kind === "tool") && rec.link === undefined;
    const same = foldable ? out.find((r) => r.kind === rec.kind && r.place === rec.place && r.summary === rec.summary && r.outcome === rec.outcome && r.link === undefined) : undefined;
    if (same) same.count++;
    else out.push({ ...rec, count: 1 });
  }
  return out;
}

/**
 * Writes one finished turn's records in one transaction: the reply's records, the user
 * messages' `input`, and drops the link of every earlier remembered record whose fact this turn
 * replaced (a replace back to the old text never gives an earlier line its Undo again).
 */
export function writeTurnRecords(
  db: Database,
  turn: { replyId?: string; records: readonly (ActionRecordInput & { count: number })[]; userIds: readonly string[]; input?: MessageInput; replaced: readonly string[]; now: number },
): void {
  // Each statement is prepared only when used: a user message's input mark never needs the records table.
  db.transaction(() => {
    if (turn.replaced.length > 0) {
      const unlink = db.query("UPDATE action_records SET link = NULL WHERE kind = 'remembered' AND link = ?");
      for (const id of turn.replaced) unlink.run(id);
    }
    if (turn.input !== undefined && turn.userIds.length > 0) {
      const setInput = db.query("UPDATE messages SET input = ? WHERE id = ? AND role = 'user'");
      for (const id of turn.userIds) setInput.run(turn.input, id);
    }
    if (turn.replyId === undefined || turn.records.length === 0) return;
    const ins = db.query("INSERT INTO action_records (id, message_id, created_at, kind, place, summary, outcome, link, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const r of turn.records) ins.run(crypto.randomUUID(), turn.replyId, turn.now, r.kind, r.place, r.summary, r.outcome, r.link ?? null, r.count);
  })();
}

/** The records of these replies, by reply id, in the order written. */
export function readActionRecords(db: Database, replyIds: readonly string[]): Map<string, ActionRecordRow[]> {
  const out = new Map<string, ActionRecordRow[]>();
  if (replyIds.length === 0) return out;
  const marks = replyIds.map(() => "?").join(", ");
  const rows = db
    .query(`SELECT id, message_id, created_at, kind, place, summary, outcome, link, count FROM action_records WHERE message_id IN (${marks}) ORDER BY rowid`)
    .all(...replyIds) as ActionRecordRow[];
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), r]);
  return out;
}

/** Deletes the records older than the retention window (run at daemon start); returns how many went. */
export function pruneActionRecords(store: Pick<MemoryStore, "rawDb">, now: number): number {
  return store.rawDb().query("DELETE FROM action_records WHERE created_at < ?").run(now - ACTION_RECORD_RETENTION_DAYS * DAY_MS).changes;
}

/**
 * Deletes the records of the turns of these messages (call inside the forget transaction).
 * A turn is a user message and every reply right after it in the same session. Erasing the user
 * message of a turn removes the records of all its replies (they hang on the replies); erasing a
 * reply removes its own.
 */
export function deleteTurnRecords(db: Database, slots: readonly (TurnSlot & { id: string })[], messageIds: readonly string[]): void {
  const del = db.query("DELETE FROM action_records WHERE message_id = ?");
  const indexOf = new Map(slots.map((s, i) => [s.id, i]));
  for (const id of messageIds) {
    const i = indexOf.get(id);
    if (i === undefined) continue;
    const s = slots[i]!;
    if (s.role === "assistant") del.run(s.id);
    if (s.role !== "user") continue;
    for (let j = i + 1; slots[j]?.role === "assistant" && slots[j]!.sessionId === s.sessionId; j++) del.run(slots[j]!.id);
  }
}
