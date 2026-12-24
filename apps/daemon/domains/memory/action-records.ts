import type { Database } from "@agentic/kernel";
import { ACTION_PLACE_MAX, ACTION_SUMMARY_MAX } from "@agentic/contracts";
import type { TurnAction, TurnActionOutcome } from "./memory-provider.js";
import type { TurnSlot } from "./turn-actions.js";
import type { MemoryStore } from "./store.js";

export const ACTION_RECORD_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
export const ACTION_RECORDS_KEPT_MS = ACTION_RECORD_RETENTION_DAYS * DAY_MS;

export type ActionRecordKind = "recalled" | "remembered" | "forgot" | "connector" | "tool";
export type MessageInput = "voice" | "text";

export interface ActionRecordInput {
  kind: ActionRecordKind;
  place: string;
  summary: string;
  outcome: TurnActionOutcome;
  link?: string;
}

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
export const ENGINE_PLACE = "Engine";
export const CONNECTOR_PLACE = "A connector";
const TOOL_SUMMARY = "Used a tool";
const RECALLED_SUMMARY = "Recalled a fact";

export function ensureMessageInputColumn(db: Database): void {
  const cols = db.query("PRAGMA table_info(messages)").all() as { name: string }[];
  if (cols.some((c) => c.name === "input")) return;
  db.exec("ALTER TABLE messages ADD COLUMN input TEXT;");
}

const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\u115F\u1160\u3164\uFFA0\u2800\u034F\u180E]+/gu;
const VISIBLE = /[\p{L}\p{N}\p{S}\p{P}]/u;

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

export function writeTurnRecords(
  db: Database,
  turn: { replyId?: string; records: readonly (ActionRecordInput & { count: number })[]; userIds: readonly string[]; input?: MessageInput; replaced: readonly string[]; now: number },
): void {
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

export function repliesWithTools(db: Database, replyIds: readonly string[]): Set<string> {
  const records = [...readActionRecords(db, replyIds)];
  return new Set(records.flatMap(([id, rows]) => (rows.some((r) => r.kind === "connector" || r.kind === "tool") ? [id] : [])));
}

export function rememberedFactIds(db: Database, replyIds: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [replyId, records] of readActionRecords(db, replyIds)) {
    const ids = records.flatMap((r) => (r.kind === "remembered" && r.outcome === "done" && r.link !== null ? [r.link] : []));
    if (ids.length > 0) out.set(replyId, ids);
  }
  return out;
}

export function pruneActionRecords(store: Pick<MemoryStore, "rawDb">, now: number): number {
  return store.rawDb().query("DELETE FROM action_records WHERE created_at < ?").run(now - ACTION_RECORDS_KEPT_MS).changes;
}

export const ACTION_RECORD_PRUNE_EVERY_MS = DAY_MS;

export interface ActionRecordRetentionOptions {
  store: Pick<MemoryStore, "rawDb">;
  now: () => number;
  every?: (fn: () => void, ms: number) => () => void;
}

function unrefInterval(fn: () => void, ms: number): () => void {
  const t = setInterval(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return () => clearInterval(t);
}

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
