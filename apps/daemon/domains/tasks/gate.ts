import type { TaskAnswer, TaskAnswerRequest, TaskMode, TaskStatus } from "@agentic/contracts";
import { pathEntry, realPath } from "@agentic/kernel";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { decide, fileAllowed, REFUSALS, type Action } from "./decide.js";
import { allGrants, grantFolder, grantInternet } from "./grants.js";
import type { Place, Surroundings } from "./places.js";
import { isAllowed, ownPermission, permissionsOf, readAsk, writeAsk, type SavedAsk, type Scope } from "./saved.js";
import type { TaskStep, TaskStore } from "./store.js";
import { writeStepText } from "./texts.js";

export interface Prepared {
  action: Action;
  target: string;
}

export interface Refused {
  refused: string;
  place?: Place;
}

export type Prepare = (step: TaskStep) => Prepared | Refused;

export interface GateDeps {
  store: TaskStore;
  mode: () => TaskMode;
  around: () => Surroundings;
  allowTool: (connectorId: string, tool: string) => boolean;
}

export type Started = ({ do: "run" } & Prepared) | { do: "waiting" | "refused" | "not_ready" };
export type Restarted = ({ do: "run"; targetChanged: boolean } & Prepared) | { do: "unknown" | "not_ready" };
export type AnswerRefusal = "not_found" | "not_waiting" | "changed" | "not_offered";
export type Answered = { ok: true } | { ok: false; error: AnswerRefusal };

export const DENIED = "The person did not allow this.";
export const NOT_ALLOWED_YET = "This was not done, and the person has not allowed this folder yet. List the folder or read the file first; that asks them.";
export const ONLY_WHOLE = "This cannot be done to this file. The person allowed only this file, to be written whole: give path and content alone.";
const NO_CARD = "This call cannot be shown to the person, so it was not run. Check its fields.";
export const INTERRUPTED = "Interrupted, and it is not known whether it finished. Check the state before trying again.";

function hashOf(step: TaskStep, target: string, saved: SavedAsk | null): string {
  const stored = saved === null ? null : readAsk(writeAsk({ ...saved, given: [] }));
  const call = [step.taskId, step.n, step.name, step.input, target, stored];
  return createHash("sha256").update(JSON.stringify(call)).digest("hex");
}

const stillThere = (folder: Scope): boolean => {
  const entry = pathEntry(folder.path);
  return entry?.kind === "folder" && entry.ino === folder.ino && realPath(folder.path) === folder.path;
};

export class Gate {
  constructor(private readonly deps: GateDeps) {}

  start(taskId: string, n: number, prepare: Prepare, now: number): Started {
    return this.deps.store.db.transaction((): Started => this.startNow(taskId, n, prepare, now)).immediate();
  }

  startAgain(taskId: string, n: number, prepare: Prepare, now: number): Restarted {
    const { store, mode } = this.deps;
    return store.db
      .transaction((): Restarted => {
        const step = store.step(taskId, n);
        if (store.task(taskId)?.status !== "working" || step?.status !== "started") return { do: "not_ready" };
        const prepared = prepare(step);
        if ("refused" in prepared || decide(prepared.action, mode(), this.situation(step)).do !== "run") {
          this.finish(step, "unknown", INTERRUPTED, now);
          return { do: "unknown" };
        }
        const targetChanged = step.askHash !== hashOf(step, prepared.target, null);
        this.markStarted(step, step.askHash);
        return { do: "run", ...prepared, targetChanged };
      })
      .immediate();
  }

  answer(taskId: string, { n, hash, answer }: TaskAnswerRequest, now: number): Answered {
    const { store } = this.deps;
    return store.db
      .transaction((): Answered => {
        const task = store.task(taskId);
        const step = store.step(taskId, n);
        if (task === undefined || step === undefined) return { ok: false, error: "not_found" };
        const saved = readAsk(step.ask);
        if (task.status !== "waiting" || step.status !== "waiting" || step.answer !== null || saved === undefined) return { ok: false, error: "not_waiting" };
        if (step.askHash !== hash) return { ok: false, error: "changed" };
        if (!saved.answers.includes(answer)) return { ok: false, error: "not_offered" };
        if (answer === "always" && !this.keep(saved, now)) {
          store.db.query("UPDATE task_steps SET status = 'queued', ask_hash = NULL WHERE task_id = ? AND n = ?").run(taskId, n);
          this.setTask(taskId, "working", now);
          return { ok: false, error: "changed" };
        }
        store.db.query("UPDATE task_steps SET answer = ? WHERE task_id = ? AND n = ?").run(answer, taskId, n);
        this.settle(step, saved, answer, task.result !== null, now);
        return { ok: true };
      })
      .immediate();
  }

  forgetConnector(id: string, now: number): string[] {
    const { db } = this.deps.store;
    return db
      .transaction(() => {
        const waiting = db.query("SELECT task_id AS taskId, n, ask FROM task_steps WHERE status = 'waiting'").all() as { taskId: string; n: number; ask: string | null }[];
        const about = waiting.filter(({ ask }) => readAsk(ask)?.connectorId?.startsWith(`${id}@`) === true);
        for (const { taskId, n } of about) {
          db.query("UPDATE task_steps SET status = 'queued', ask = NULL, ask_hash = NULL, answer = NULL WHERE task_id = ? AND n = ?").run(taskId, n);
          if (this.deps.store.task(taskId)?.status === "waiting") this.setTask(taskId, "working", now);
        }
        return about.map(({ taskId }) => taskId);
      })
      .immediate();
  }

  private startNow(taskId: string, n: number, prepare: Prepare, now: number): Started {
    const { store, mode } = this.deps;
    const step = store.step(taskId, n);
    if (store.task(taskId)?.status !== "working" || step === undefined) return { do: "not_ready" };
    if (step.status === "waiting" && step.answer === null) {
      this.setTask(taskId, "waiting", now);
      return { do: "waiting" };
    }
    const answered = step.status === "waiting" && isAllowed(step.answer);
    if (step.status !== "queued" && !answered) return { do: "not_ready" };
    if (store.steps(taskId).some((s) => s.status === "started")) return { do: "not_ready" };
    const prepared = prepare(step);
    if ("refused" in prepared) return this.refuse(step, this.reasonFor(step, prepared), now);

    const saved = readAsk(step.ask);
    const unchanged = answered && saved !== undefined && step.askHash === hashOf(step, prepared.target, saved);
    const answer = step.answer === "once" && !unchanged ? null : step.answer;
    const decision = decide(prepared.action, mode(), this.situation(step, answer));
    if (decision.do === "refuse") return this.refuse(step, REFUSALS[decision.why], now, decision.why === "denied");
    if (decision.do === "ask") {
      const { ask, answers, scope, connectorId } = decision;
      const given = saved === undefined ? [] : [...saved.given, ...ownPermission(saved, answer)];
      const next: SavedAsk = { ask, answers, scope, connectorId, given };
      if (readAsk(writeAsk(next)) === undefined) return this.refuse(step, NO_CARD, now);
      const hash = hashOf(step, prepared.target, next);
      const consumes = answer === "once" || answer === "task" || (answer === "always" && ask.kind === "connector");
      if (!unchanged || !consumes || hash !== step.askHash) {
        store.db
          .query("UPDATE task_steps SET status = 'waiting', ask = ?, ask_hash = ?, answer = NULL WHERE task_id = ? AND n = ?")
          .run(writeAsk(next), hash, taskId, n);
        this.setTask(taskId, "waiting", now);
        return { do: "waiting" };
      }
    }
    if (step.kind === "user") store.db.query("UPDATE task_steps SET status = 'done', ended_at = ? WHERE task_id = ? AND n = ?").run(now, taskId, n);
    else this.markStarted(step, hashOf(step, prepared.target, null));
    return { do: "run", ...prepared };
  }

  private reasonFor(step: TaskStep, { refused, place }: Refused): string {
    if (place === undefined) return refused;
    const situation = this.situation(step);
    const reading = decide({ kind: "read", place }, this.deps.mode(), situation);
    if (reading.do === "run") return refused;
    if (fileAllowed(place, permissionsOf(situation.steps))) return ONLY_WHOLE;
    return reading.do === "refuse" ? REFUSALS[reading.why] : NOT_ALLOWED_YET;
  }

  private situation(step: TaskStep, answer: TaskAnswer | null = step.answer): Parameters<typeof decide>[2] {
    const { store, around } = this.deps;
    const steps = store.steps(step.taskId).map((s) => (s.n === step.n ? { ...s, answer } : s));
    const { home, dataDir } = around();
    return { n: step.n, steps, grants: allGrants(store.db), around: { home: realPath(home) ?? home, dataDir } };
  }

  private keep({ ask, scope, connectorId }: SavedAsk, now: number): boolean {
    const { db } = this.deps.store;
    if (ask.kind === "connector") return connectorId !== null && this.deps.allowTool(connectorId, ask.tool);
    if (scope === null) return false;
    const folder = ask.kind === "file" ? { path: dirname(scope.path), ino: scope.ino } : scope;
    if (!stillThere(folder)) return false;
    if (ask.kind === "internet") return grantInternet(db, folder);
    grantFolder(db, folder, now);
    return true;
  }

  private settle(step: TaskStep, saved: SavedAsk, answer: TaskAnswer, hadResult: boolean, now: number): void {
    const denied = answer === "deny";
    if (step.kind !== "user") {
      if (denied) this.finish(step, "done", DENIED, now);
      this.setTask(step.taskId, "working", now);
      return;
    }
    this.deps.store.db.query("UPDATE task_steps SET status = 'done', ended_at = ? WHERE task_id = ? AND n = ?").run(now, step.taskId, step.n);
    const newTask = saved.ask.kind === "start" && saved.ask.starts === "task";
    if (!denied) this.deps.store.db.query("UPDATE tasks SET result = NULL WHERE id = ?").run(step.taskId);
    this.setTask(step.taskId, !denied ? "working" : newTask ? "stopped" : hadResult ? "done" : "working", now);
  }

  private refuse(step: TaskStep, text: string, now: number, wasDenied = false): Started {
    this.finish(step, "done", text, now);
    if (step.kind === "user" || wasDenied) this.deps.store.db.query("UPDATE task_steps SET answer = 'deny' WHERE task_id = ? AND n = ?").run(step.taskId, step.n);
    if (step.kind === "user" && step.n === 1) this.setTask(step.taskId, "stopped", now);
    return { do: "refused" };
  }

  private finish(step: TaskStep, status: "done" | "unknown", text: string, now: number): void {
    this.deps.store.db
      .query("UPDATE task_steps SET status = ?, output = ?, ended_at = ? WHERE task_id = ? AND n = ?")
      .run(status, writeStepText({ text }), now, step.taskId, step.n);
  }

  private markStarted(step: TaskStep, hash: string | null): void {
    this.deps.store.db
      .query("UPDATE task_steps SET status = 'started', attempts = attempts + 1, ask_hash = ? WHERE task_id = ? AND n = ?")
      .run(hash, step.taskId, step.n);
  }

  private setTask(id: string, status: TaskStatus, now: number): void {
    const endedAt = status === "stopped" ? now : null;
    this.deps.store.db.query("UPDATE tasks SET status = ?, updated_at = ?, ended_at = coalesce(?, ended_at) WHERE id = ?").run(status, now, endedAt, id);
  }
}
