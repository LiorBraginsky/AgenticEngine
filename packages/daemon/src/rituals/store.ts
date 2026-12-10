/**
 * Rituals, ritual runs and commitments (spec rituals-and-commitments §1).
 *
 * A separate SQLite file, `<dataDir>/rituals.sqlite`: the memory DB and its schema are untouched.
 * `RitualStore` is the interface the rest of the daemon uses, so a later backend (mobile, hosted;
 * ADR-0018) can replace bun:sqlite. Text fields are user content: never logged here.
 */
import { Database } from "bun:sqlite";
import { join } from "node:path";

export const LIMITS = {
  ritualsMax: 20,
  timesPerRitual: 8,
  openCommitmentsMax: 200,
  textMax: 300,
  nameMax: 80,
  purposeMax: 300,
  draftMax: 8000,
} as const;

/** A started run counts as "in progress" this long; after that it reads as done. */
export const RUN_ACTIVE_MS = 30 * 60_000;

export interface Ritual {
  id: string;
  name: string;
  purpose: string;
  /** Local wall-clock times "HH:MM", sorted, unique. */
  times: string[];
  /** 0 = Sunday … 6 = Saturday; empty = every day. */
  days: number[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type RunStatus = "due" | "started" | "done" | "missed" | "skipped";

export interface RitualRun {
  id: string;
  ritualId: string;
  scheduledFor: number;
  status: RunStatus;
  startedAt: number | null;
  threadId: string | null;
  handoffSent: boolean;
}

export type CommitmentStatus = "open" | "done" | "dropped";
export type PrepStatus = "none" | "queued" | "running" | "ready" | "failed";

export interface Commitment {
  id: string;
  text: string;
  dueAt: number | null;
  status: CommitmentStatus;
  runId: string | null;
  prepStatus: PrepStatus;
  prepResult: string | null;
  prepSeen: boolean;
  reminded: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface RitualInput {
  name: string;
  purpose?: string;
  times: string[];
  days?: number[];
  enabled?: boolean;
}

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface RitualStore {
  listRituals(): Ritual[];
  getRitual(id: string): Ritual | undefined;
  findRitualByName(name: string): Ritual | undefined;
  createRitual(input: RitualInput, now: number): StoreResult<Ritual>;
  updateRitual(id: string, patch: Partial<RitualInput>, now: number): StoreResult<Ritual>;
  deleteRitual(id: string): boolean;

  /** Insert a run unless (ritual, scheduledFor) already has one; returns the new run or undefined. */
  insertRun(ritualId: string, scheduledFor: number, status: RunStatus): RitualRun | undefined;
  getRun(id: string): RitualRun | undefined;
  listRuns(statuses: RunStatus[], limit: number): RitualRun[];
  /** Mark started and bind to a thread; any other started run becomes done. */
  startRun(id: string, threadId: string, now: number): RitualRun | undefined;
  setRunStatus(id: string, status: RunStatus): boolean;
  markHandoffSent(id: string): void;
  /** The started run bound to this thread, if still within RUN_ACTIVE_MS. */
  activeRunForThread(threadId: string, now: number): RitualRun | undefined;

  addCommitment(c: { text: string; dueAt: number | null; runId: string | null; prepare: boolean }, now: number): StoreResult<Commitment>;
  getCommitment(id: string): Commitment | undefined;
  /** Open ones, plus those closed after `closedSince`. Newest first. */
  listCommitments(closedSince: number): Commitment[];
  openCommitments(limit: number): Commitment[];
  updateCommitment(id: string, patch: { status?: CommitmentStatus; dueAt?: number | null; prepSeen?: boolean }, now: number): Commitment | undefined;
  deleteCommitment(id: string): boolean;
  /** Open commitments whose due time is at or before `now` and that were not reminded yet. */
  dueUnreminded(now: number): Commitment[];
  markReminded(id: string): void;
  nextQueuedPrep(): Commitment | undefined;
  setPrep(id: string, status: PrepStatus, result: string | null, now: number): void;
  /** Commitments of a run that still wait for prep (queued or running). */
  pendingPrepCount(runId: string): number;

  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  close(): void;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validate and normalise a ritual's fields (also used by the HTTP and tool parsers). */
export function normaliseRitual(input: RitualInput): StoreResult<Required<RitualInput>> {
  const name = input.name.trim().slice(0, LIMITS.nameMax);
  if (name === "") return { ok: false, error: "name_required" };
  const times = [...new Set(input.times.map((t) => t.trim()))].sort();
  if (times.length === 0) return { ok: false, error: "times_required" };
  if (times.length > LIMITS.timesPerRitual) return { ok: false, error: "too_many_times" };
  if (!times.every((t) => HHMM.test(t))) return { ok: false, error: "bad_time" };
  const days = [...new Set(input.days ?? [])].sort();
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return { ok: false, error: "bad_day" };
  return {
    ok: true,
    value: { name, purpose: (input.purpose ?? "").trim().slice(0, LIMITS.purposeMax), times, days, enabled: input.enabled ?? true },
  };
}

interface RitualRow { id: string; name: string; purpose: string; times: string; days: string; enabled: number; created_at: number; updated_at: number }
interface RunRow { id: string; ritual_id: string; scheduled_for: number; status: RunStatus; started_at: number | null; thread_id: string | null; handoff_sent: number }
interface CommitmentRow {
  id: string; text: string; due_at: number | null; status: CommitmentStatus; run_id: string | null; prep_status: PrepStatus;
  prep_result: string | null; prep_seen: number; reminded: number; created_at: number; updated_at: number;
}

function parseJsonArray<T>(raw: string, guard: (x: unknown) => x is T): T[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(guard) : [];
  } catch {
    return [];
  }
}

const toRitual = (r: RitualRow): Ritual => ({
  id: r.id,
  name: r.name,
  purpose: r.purpose,
  times: parseJsonArray(r.times, (x): x is string => typeof x === "string"),
  days: parseJsonArray(r.days, (x): x is number => typeof x === "number"),
  enabled: r.enabled === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const toRun = (r: RunRow): RitualRun => ({
  id: r.id, ritualId: r.ritual_id, scheduledFor: r.scheduled_for, status: r.status,
  startedAt: r.started_at, threadId: r.thread_id, handoffSent: r.handoff_sent === 1,
});
const toCommitment = (r: CommitmentRow): Commitment => ({
  id: r.id, text: r.text, dueAt: r.due_at, status: r.status, runId: r.run_id, prepStatus: r.prep_status,
  prepResult: r.prep_result, prepSeen: r.prep_seen === 1, reminded: r.reminded === 1, createdAt: r.created_at, updatedAt: r.updated_at,
});

export class SqliteRitualStore implements RitualStore {
  private readonly db: Database;

  constructor(opts: { dataDir: string } | { path: ":memory:" }) {
    this.db = new Database("path" in opts ? opts.path : join(opts.dataDir, "rituals.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rituals (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL DEFAULT '',
        times TEXT NOT NULL, days TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ritual_runs (
        id TEXT PRIMARY KEY, ritual_id TEXT NOT NULL, scheduled_for INTEGER NOT NULL, status TEXT NOT NULL,
        started_at INTEGER, thread_id TEXT, handoff_sent INTEGER NOT NULL DEFAULT 0,
        UNIQUE (ritual_id, scheduled_for));
      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, due_at INTEGER, status TEXT NOT NULL DEFAULT 'open',
        run_id TEXT, prep_status TEXT NOT NULL DEFAULT 'none', prep_result TEXT, prep_seen INTEGER NOT NULL DEFAULT 0,
        reminded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // A prep cut off by a quit or crash would show "preparing" forever: queue it again.
    this.db.exec("UPDATE commitments SET prep_status = 'queued' WHERE prep_status = 'running'");
  }

  listRituals(): Ritual[] {
    return (this.db.query("SELECT * FROM rituals ORDER BY created_at").all() as RitualRow[]).map(toRitual);
  }

  getRitual(id: string): Ritual | undefined {
    const r = this.db.query("SELECT * FROM rituals WHERE id = ?").get(id) as RitualRow | null;
    return r ? toRitual(r) : undefined;
  }

  findRitualByName(name: string): Ritual | undefined {
    const want = name.trim().toLocaleLowerCase();
    return this.listRituals().find((r) => r.name.toLocaleLowerCase() === want);
  }

  createRitual(input: RitualInput, now: number): StoreResult<Ritual> {
    const n = normaliseRitual(input);
    if (!n.ok) return n;
    if (this.listRituals().length >= LIMITS.ritualsMax) return { ok: false, error: "too_many_rituals" };
    if (this.findRitualByName(n.value.name)) return { ok: false, error: "name_taken" };
    const id = crypto.randomUUID();
    this.db
      .query("INSERT INTO rituals (id, name, purpose, times, days, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, n.value.name, n.value.purpose, JSON.stringify(n.value.times), JSON.stringify(n.value.days), n.value.enabled ? 1 : 0, now, now);
    return { ok: true, value: this.getRitual(id)! };
  }

  updateRitual(id: string, patch: Partial<RitualInput>, now: number): StoreResult<Ritual> {
    const cur = this.getRitual(id);
    if (!cur) return { ok: false, error: "not_found" };
    if (patch.name !== undefined) {
      const other = this.findRitualByName(patch.name);
      if (other && other.id !== id) return { ok: false, error: "name_taken" };
    }
    const n = normaliseRitual({
      name: patch.name ?? cur.name,
      purpose: patch.purpose ?? cur.purpose,
      times: patch.times ?? cur.times,
      days: patch.days ?? cur.days,
      enabled: patch.enabled ?? cur.enabled,
    });
    if (!n.ok) return n;
    this.db
      .query("UPDATE rituals SET name = ?, purpose = ?, times = ?, days = ?, enabled = ?, updated_at = ? WHERE id = ?")
      .run(n.value.name, n.value.purpose, JSON.stringify(n.value.times), JSON.stringify(n.value.days), n.value.enabled ? 1 : 0, now, id);
    return { ok: true, value: this.getRitual(id)! };
  }

  deleteRitual(id: string): boolean {
    const tx = this.db.transaction(() => {
      this.db.query("DELETE FROM ritual_runs WHERE ritual_id = ? AND status = 'due'").run(id);
      return this.db.query("DELETE FROM rituals WHERE id = ?").run(id).changes > 0;
    });
    return tx();
  }

  insertRun(ritualId: string, scheduledFor: number, status: RunStatus): RitualRun | undefined {
    const id = crypto.randomUUID();
    const res = this.db
      .query("INSERT OR IGNORE INTO ritual_runs (id, ritual_id, scheduled_for, status) VALUES (?, ?, ?, ?)")
      .run(id, ritualId, scheduledFor, status);
    return res.changes > 0 ? this.getRun(id) : undefined;
  }

  getRun(id: string): RitualRun | undefined {
    const r = this.db.query("SELECT * FROM ritual_runs WHERE id = ?").get(id) as RunRow | null;
    return r ? toRun(r) : undefined;
  }

  listRuns(statuses: RunStatus[], limit: number): RitualRun[] {
    if (statuses.length === 0) return [];
    const marks = statuses.map(() => "?").join(", ");
    return (
      this.db.query(`SELECT * FROM ritual_runs WHERE status IN (${marks}) ORDER BY scheduled_for DESC LIMIT ?`).all(...statuses, limit) as RunRow[]
    ).map(toRun);
  }

  startRun(id: string, threadId: string, now: number): RitualRun | undefined {
    const tx = this.db.transaction(() => {
      const run = this.getRun(id);
      if (!run || !this.getRitual(run.ritualId)) return undefined;
      // Idempotent: a retry of the same start (lost reply) succeeds.
      if (run.status === "started" && run.threadId === threadId) return run;
      if (run.status !== "due" && run.status !== "missed" && run.status !== "skipped") return undefined;
      this.db.query("UPDATE ritual_runs SET status = 'done' WHERE status = 'started'").run();
      this.db.query("UPDATE ritual_runs SET status = 'started', started_at = ?, thread_id = ? WHERE id = ?").run(now, threadId, id);
      return this.getRun(id);
    });
    return tx();
  }

  setRunStatus(id: string, status: RunStatus): boolean {
    return this.db.query("UPDATE ritual_runs SET status = ? WHERE id = ?").run(status, id).changes > 0;
  }

  markHandoffSent(id: string): void {
    this.db.query("UPDATE ritual_runs SET handoff_sent = 1 WHERE id = ?").run(id);
  }

  activeRunForThread(threadId: string, now: number): RitualRun | undefined {
    const r = this.db
      .query("SELECT * FROM ritual_runs WHERE status = 'started' AND thread_id = ? AND started_at >= ? ORDER BY started_at DESC LIMIT 1")
      .get(threadId, now - RUN_ACTIVE_MS) as RunRow | null;
    return r ? toRun(r) : undefined;
  }

  addCommitment(c: { text: string; dueAt: number | null; runId: string | null; prepare: boolean }, now: number): StoreResult<Commitment> {
    const text = c.text.trim().slice(0, LIMITS.textMax);
    if (text === "") return { ok: false, error: "text_required" };
    const open = (this.db.query("SELECT COUNT(*) AS n FROM commitments WHERE status = 'open'").get() as { n: number }).n;
    if (open >= LIMITS.openCommitmentsMax) return { ok: false, error: "too_many_open_commitments" };
    const id = crypto.randomUUID();
    this.db
      .query("INSERT INTO commitments (id, text, due_at, run_id, prep_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, text, c.dueAt, c.runId, c.prepare ? "queued" : "none", now, now);
    return { ok: true, value: this.getCommitment(id)! };
  }

  getCommitment(id: string): Commitment | undefined {
    const r = this.db.query("SELECT * FROM commitments WHERE id = ?").get(id) as CommitmentRow | null;
    return r ? toCommitment(r) : undefined;
  }

  listCommitments(closedSince: number): Commitment[] {
    return (
      this.db
        .query("SELECT * FROM commitments WHERE status = 'open' OR updated_at >= ? ORDER BY created_at DESC LIMIT 300")
        .all(closedSince) as CommitmentRow[]
    ).map(toCommitment);
  }

  openCommitments(limit: number): Commitment[] {
    return (
      this.db
        .query("SELECT * FROM commitments WHERE status = 'open' ORDER BY (due_at IS NULL), due_at, created_at DESC LIMIT ?")
        .all(limit) as CommitmentRow[]
    ).map(toCommitment);
  }

  updateCommitment(id: string, patch: { status?: CommitmentStatus; dueAt?: number | null; prepSeen?: boolean }, now: number): Commitment | undefined {
    const cur = this.getCommitment(id);
    if (!cur) return undefined;
    const dueChanged = patch.dueAt !== undefined && patch.dueAt !== cur.dueAt;
    this.db
      .query("UPDATE commitments SET status = ?, due_at = ?, prep_seen = ?, reminded = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.status ?? cur.status,
        patch.dueAt !== undefined ? patch.dueAt : cur.dueAt,
        (patch.prepSeen ?? cur.prepSeen) ? 1 : 0,
        dueChanged ? 0 : cur.reminded ? 1 : 0,
        now,
        id,
      );
    return this.getCommitment(id);
  }

  deleteCommitment(id: string): boolean {
    return this.db.query("DELETE FROM commitments WHERE id = ?").run(id).changes > 0;
  }

  dueUnreminded(now: number): Commitment[] {
    return (
      this.db
        .query("SELECT * FROM commitments WHERE status = 'open' AND reminded = 0 AND due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT 20")
        .all(now) as CommitmentRow[]
    ).map(toCommitment);
  }

  markReminded(id: string): void {
    this.db.query("UPDATE commitments SET reminded = 1 WHERE id = ?").run(id);
  }

  nextQueuedPrep(): Commitment | undefined {
    const r = this.db
      .query("SELECT * FROM commitments WHERE prep_status = 'queued' AND status = 'open' ORDER BY created_at LIMIT 1")
      .get() as CommitmentRow | null;
    return r ? toCommitment(r) : undefined;
  }

  setPrep(id: string, status: PrepStatus, result: string | null, now: number): void {
    this.db
      .query("UPDATE commitments SET prep_status = ?, prep_result = ?, prep_seen = 0, updated_at = ? WHERE id = ?")
      .run(status, result === null ? null : result.slice(0, LIMITS.draftMax), now, id);
  }

  pendingPrepCount(runId: string): number {
    return (
      this.db
        .query("SELECT COUNT(*) AS n FROM commitments WHERE run_id = ? AND status = 'open' AND prep_status IN ('queued', 'running')")
        .get(runId) as { n: number }
    ).n;
  }

  getMeta(key: string): string | undefined {
    const r = this.db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null;
    return r?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  close(): void {
    this.db.close();
  }
}
