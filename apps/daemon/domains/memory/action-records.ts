/**
 * action-records.ts — Engine's actions under a reply, kept as short records.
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
/** Engine's own tools (and a call to no declared tool) show under this place. */
export const ENGINE_PLACE = "Engine";
/** A connector call whose display name has nothing visible left shows under this place. */
export const CONNECTOR_PLACE = "A connector";
/** A connector / tool call whose summary has nothing visible left shows this summary. */
const TOOL_SUMMARY = "Used a tool";
const RECALLED_SUMMARY = "Recalled a fact";

/** A store made before records: messages gain the nullable `input` column (old rows stay NULL). */
export function ensureMessageInputColumn(db: Database): void {
  const cols = db.query("PRAGMA table_info(messages)").all() as { name: string }[];
  if (cols.some((c) => c.name === "input")) return;
  db.exec("ALTER TABLE messages ADD COLUMN input TEXT;");
}

/**
 * What never stays in a place or summary, by Unicode property: controls (Cc), format characters
 * (Cf: bidi marks, overrides, isolates, zero-width), line and paragraph separators (Zl, Zp),
 * private-use (Co) and unassigned (Cn) code points, and the letters that draw as blank. A remote
 * connector name could use any of them to hide or reorder text. Each becomes a space.
 */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\u115F\u1160\u3164\uFFA0\u2800\u034F\u180E]+/gu;
/** Something a reader can see: a letter, digit, symbol or punctuation mark. */
const VISIBLE = /[\p{L}\p{N}\p{S}\p{P}]/u;

/**
 * One line, no control or invisible characters, whitespace runs collapsed, at most `max` UTF-16
 * units (the contract's bound), cut on a code-point boundary: never half a surrogate pair. Nothing
 * visible left gives "".
 */
export function capped(text: string, max: number): string {
  const flat = text.replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (!VISIBLE.test(flat)) return "";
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
 * A connector / tool call is never dropped for its label: an empty place becomes the app's
 * CONNECTOR_PLACE or ENGINE_PLACE, an empty summary "Used a tool" (a real call never vanishes
 * from the line); an empty memory record is not written.
 * Identical connector / tool records (kind, place, summary, outcome, no link) fold into one with
 * a count; a memory record never folds (each names its own fact, or is counted on its own).
 */
export function turnRecords(recalled: readonly string[] | undefined, actions: readonly TurnAction[] | undefined): (ActionRecordInput & { count: number })[] {
  const out: (ActionRecordInput & { count: number })[] = [];
  for (const id of new Set(recalled ?? [])) out.push({ kind: "recalled", place: MEMORY_PLACE, summary: RECALLED_SUMMARY, outcome: "done", link: id, count: 1 });
  for (const a of actions ?? []) {
    const l = a.label;
    if (l === undefined) continue;
    const call = l.kind === "connector" || l.kind === "tool";
    const place = capped(l.place, ACTION_PLACE_MAX) || (call ? (l.kind === "connector" ? CONNECTOR_PLACE : ENGINE_PLACE) : "");
    const summary = capped(l.summary, ACTION_SUMMARY_MAX) || (call ? TOOL_SUMMARY : "");
    const rec = { kind: l.kind, place, summary, outcome: a.outcome, ...(l.factId === undefined ? {} : { link: l.factId }) };
    if (rec.place === "" || rec.summary === "") continue;
    const foldable = call && rec.link === undefined;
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

/** Deletes the records older than the retention window; returns how many went. */
export function pruneActionRecords(store: Pick<MemoryStore, "rawDb">, now: number): number {
  return store.rawDb().query("DELETE FROM action_records WHERE created_at < ?").run(now - ACTION_RECORD_RETENTION_DAYS * DAY_MS).changes;
}

/** How often a running daemon prunes the records. */
export const ACTION_RECORD_PRUNE_EVERY_MS = DAY_MS;

export interface ActionRecordRetentionOptions {
  store: Pick<MemoryStore, "rawDb">;
  now: () => number;
  /** Repeating-timer seam for tests; returns a cancel function. Default: an unref'd setInterval. */
  every?: (fn: () => void, ms: number) => () => void;
}

/** setInterval, unref'd so the retention never holds the process open. */
function unrefInterval(fn: () => void, ms: number): () => void {
  const t = setInterval(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}

/**
 * Prunes the records now (daemon start) and then once a day while the daemon runs, so a daemon
 * that runs for weeks keeps nothing past the window. A failing prune is logged by error class
 * only and the next day's run still happens. Returns the stop function (call it on daemon stop).
 */
export function startActionRecordRetention(opts: ActionRecordRetentionOptions): () => void {
  const run = (): void => {
    try {
      pruneActionRecords(opts.store, opts.now());
    } catch (err) {
      console.error("[memory] action-record prune failed:", err instanceof Error ? err.name : "non-Error thrown");
    }
  };
  run();
  return (opts.every ?? unrefInterval)(run, ACTION_RECORD_PRUNE_EVERY_MS);
}

/**
 * Deletes the records of the turns of these messages (call inside the forget transaction).
 * A turn is the user messages in a row and every reply right after them, all in one session.
 * Erasing any user message of a turn removes the records of all its replies (they hang on the
 * replies); erasing a reply removes its own. Never a neighbouring turn's: the walk stops at a
 * message of another session, and at a user message after the replies.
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
    let j = i + 1;
    while (slots[j]?.role === "user" && slots[j]!.sessionId === s.sessionId) j++;
    for (; slots[j]?.role === "assistant" && slots[j]!.sessionId === s.sessionId; j++) del.run(slots[j]!.id);
  }
}
