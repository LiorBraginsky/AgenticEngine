import { createHash } from "node:crypto";
import type { TaskFailure, ThinkingLevel } from "@agentic/contracts";
import type { Database } from "@agentic/kernel";
import { INTERRUPTED, type Gate, type Prepare, type Prepared } from "./gate.js";
import { readAnswerNote, writeAnswerNote, type ModelAnswer } from "./model-answer.js";
import type { Task, TaskStep, TaskStore } from "./store.js";
import { readStepText, writeStepText, type StepText } from "./texts.js";
import type { TaskTool } from "./tool.js";

const MAX_ATTEMPTS = 3;
const MAX_PROBLEMS = 3;
const MAX_SAME_CALLS = 5;
const ROUND_CALLS = 20;
const ROUND_REPEATS = 4;
const MAX_POLLING_CALLS = 200;
const NOT_RUN = "Not run: the person stopped the task before this and then wrote a new message.";

export type Begun = ({ do: "run"; targetChanged: boolean } & Prepared) | { do: "closed" } | { do: "left" };

export interface NewTask {
  threadId: string;
  title: string;
  brief: string;
  folder?: string;
  modelRef?: string;
  thinking?: ThinkingLevel;
  urls: string[];
  asksFirst: boolean;
}

export type StepGate = Pick<Gate, "start" | "startAgain">;

export class RunLog {
  private readonly db: Database;
  private readonly resumedAfter = new Map<string, number>();

  constructor(
    private readonly store: TaskStore,
    private readonly gate: StepGate,
  ) {
    this.db = store.db;
  }

  workingIds(): string[] {
    return (this.db.query("SELECT id FROM tasks WHERE status = 'working' ORDER BY created_at, id").all() as { id: string }[]).map((r) => r.id);
  }

  create({ threadId, title, brief, folder, modelRef, thinking, urls, asksFirst }: NewTask, now: number): Task {
    const text = folder === undefined ? brief : `${brief}\n\nFolder: ${folder}`;
    return this.db
      .transaction(() => {
        const { id } = this.store.create({ threadId, title, ...(modelRef === undefined ? {} : { modelRef }), ...(thinking === undefined ? {} : { thinking }) }, { text, urls }, now, asksFirst ? "queued" : "done");
        if (asksFirst) this.gate.start(id, 1, afterOutsideText("task", brief, folder ?? null), now);
        return this.store.task(id)!;
      })
      .immediate();
  }

  openStep(taskId: string): TaskStep | undefined {
    const next = this.db
      .query("SELECT min(n) AS n FROM task_steps WHERE task_id = ? AND status IN ('queued','waiting','started')")
      .get(taskId) as { n: number | null };
    return next.n === null ? undefined : this.store.step(taskId, next.n);
  }

  begin(taskId: string, n: number, tool: (Pick<TaskTool, "afterCrash"> & { prepare: Prepare }) | undefined, now: number): Begun {
    return this.whileWorking<Begun>(taskId, { do: "left" }, () => {
      this.db.query("UPDATE tasks SET retry_at = NULL WHERE id = ?").run(taskId);
      const step = this.store.step(taskId, n)!;
      if (step.status === "started") {
        if (tool === undefined || tool.afterCrash === "leave") {
          this.closeStep(taskId, n, "unknown", { text: INTERRUPTED }, now);
          return { do: "closed" };
        }
        if (step.attempts >= MAX_ATTEMPTS) {
          this.end(taskId, "failed", "crashing", now);
          return { do: "left" };
        }
        const again = this.gate.startAgain(taskId, n, tool.prepare, now);
        return again.do === "run" ? again : { do: "closed" };
      }
      if (step.kind === "user" && step.status === "queued") {
        const text = readStepText(step.input)?.text ?? "";
        return { do: this.gate.start(taskId, n, afterOutsideText(step.n === 1 ? "task" : "message", text, null), now).do === "waiting" ? "left" : "closed" };
      }
      const prepare = tool === undefined ? () => ({ refused: `There is no tool named ${step.name} now. If it belongs to a connected service, that service was removed, turned off or could not be reached.` }) : tool.prepare;
      const started = this.gate.start(taskId, n, prepare, now);
      if (started.do === "not_ready") throw new Error("the next step cannot start");
      if (started.do === "waiting") return { do: "left" };
      return started.do === "run" ? { ...started, targetChanged: false } : { do: "closed" };
    });
  }

  finish(taskId: string, n: number, output: StepText, now: number): void {
    this.whileWorking(taskId, undefined, () => this.closeStep(taskId, n, "done", output, now));
  }

  interrupted(taskId: string, n: number): void {
    this.db.query("UPDATE task_steps SET attempts = attempts - 1 WHERE task_id = ? AND n = ? AND status = 'started' AND attempts > 1").run(taskId, n);
  }

  answered(taskId: string, seen: number, answer: ModelAnswer, now: number): void {
    this.whileWorking(taskId, undefined, () => {
      const late = this.store.steps(taskId).some((s) => s.n > seen && s.answer !== "deny");
      this.db.query("UPDATE task_steps SET n = -n WHERE task_id = ? AND n > ?").run(taskId, seen);
      const input = writeAnswerNote(answer);
      this.store.addStep(taskId, { kind: "model", status: "done", output: answer.text, modelRef: answer.modelRef, ...(input ? { input } : {}) }, now);
      const calls = answer.problem ? [] : answer.calls;
      for (const call of calls) {
        this.store.addStep(taskId, { kind: "tool", status: "queued", name: call.name, callId: call.id, input: JSON.stringify(call.input ?? {}) }, now);
      }
      this.db.query("UPDATE task_steps SET n = ? - n WHERE task_id = ? AND n < 0").run(1 + calls.length, taskId);
      this.db.query("UPDATE tasks SET retry_at = NULL, updated_at = ? WHERE id = ?").run(now, taskId);

      if (this.isStuck(taskId, answer.problem ? "model" : calls.length > 0 ? "tool" : undefined) || this.goesRound(taskId, calls.length)) this.end(taskId, "failed", "model", now);
      else if (!answer.problem && calls.length === 0 && !late) {
        this.db.query("UPDATE tasks SET result = ? WHERE id = ?").run(answer.text, taskId);
        this.end(taskId, "done", null, now);
      }
    });
  }

  fail(taskId: string, reason: TaskFailure, now: number): void {
    this.whileWorking(taskId, undefined, () => this.end(taskId, "failed", reason, now));
  }

  keepModel(taskId: string, modelRef: string): void {
    this.db.query("UPDATE tasks SET model_ref = ? WHERE id = ? AND model_ref IS NULL AND status = 'working'").run(modelRef, taskId);
  }

  waitForPlan(taskId: string, now: number): void {
    this.whileWorking(taskId, undefined, () =>
      this.db.query("UPDATE tasks SET status = 'waiting', retry_at = NULL, updated_at = ? WHERE id = ?").run(now, taskId),
    );
  }

  planSettled(taskId: string, now: number): boolean {
    return this.db.query("UPDATE tasks SET status = 'working', updated_at = ? WHERE id = ? AND status = 'waiting'").run(now, taskId).changes > 0;
  }

  pause(taskId: string, retryAt: number, now: number): void {
    this.whileWorking(taskId, undefined, () => this.db.query("UPDATE tasks SET retry_at = ?, updated_at = ? WHERE id = ?").run(retryAt, now, taskId));
  }

  shrink(taskId: string, contextChars: number, now: number): void {
    this.whileWorking(taskId, undefined, () =>
      this.db.query("UPDATE tasks SET context_chars = ?, updated_at = ? WHERE id = ?").run(contextChars, now, taskId),
    );
  }

  stop(taskId: string, now: number): boolean {
    return (
      this.db
        .query("UPDATE tasks SET status = 'stopped', reason = NULL, retry_at = NULL, updated_at = ?1, ended_at = ?1 WHERE id = ?2 AND status IN ('working','waiting')")
        .run(now, taskId).changes > 0
    );
  }

  resume(taskId: string, modelRef: string | null | undefined, now: number): boolean {
    return this.db
      .transaction(() => {
        const task = this.store.task(taskId);
        if (task?.status !== "stopped" && task?.status !== "failed" && !(task?.status === "working" && task.retryAt !== null)) return false;
        if (this.store.step(taskId, 1)?.answer === "deny") return false;
        this.reopen(taskId, now);
        this.resumedAfter.set(taskId, this.store.steps(taskId).at(-1)?.n ?? 0);
        if (modelRef !== undefined) {
          this.db.query("UPDATE tasks SET model_ref = ?, context_chars = NULL WHERE id = ?").run(modelRef, taskId);
          this.renewCard(taskId, modelRef);
        }
        return true;
      })
      .immediate();
  }

  useModel(taskId: string, modelRef: string, now: number): void {
    this.db.transaction(() => {
      this.db
        .query("UPDATE tasks SET model_ref = ?1, context_chars = NULL, retry_at = NULL, updated_at = iif(status = 'done', updated_at, ?2) WHERE id = ?3")
        .run(modelRef, now, taskId);
      this.renewCard(taskId, modelRef);
    }).immediate();
  }

  think(taskId: string, thinking: ThinkingLevel): boolean {
    return this.db
      .query("UPDATE tasks SET thinking = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM task_steps WHERE task_id = tasks.id AND n = 1 AND answer = 'deny')")
      .run(thinking, taskId).changes > 0;
  }

  private renewCard(taskId: string, modelRef: string | null): void {
    const card = this.store.openSteps(taskId).find((s) => s.kind === "user" && s.status === "waiting" && s.askHash !== null);
    if (card === undefined) return;
    const hash = createHash("sha256").update(JSON.stringify([card.askHash, modelRef])).digest("hex");
    this.db.query("UPDATE task_steps SET ask_hash = ? WHERE task_id = ? AND n = ?").run(hash, taskId, card.n);
  }

  message(taskId: string, said: StepText, now: number, afterCard = false): boolean {
    return this.db
      .transaction(() => {
        const task = this.store.task(taskId);
        if (task === undefined || this.store.step(taskId, 1)?.answer === "deny") return false;
        if (task.status === "stopped") {
          this.db
            .query("UPDATE task_steps SET status = 'done', output = ?, ended_at = ? WHERE task_id = ? AND kind = 'tool' AND (status = 'queued' OR (status = 'waiting' AND answer IS NOT NULL))")
            .run(writeStepText({ text: NOT_RUN }), now, taskId);
        }
        if (task.status !== "working") this.reopen(taskId, now);
        if (!afterCard) this.db.query("UPDATE tasks SET result = NULL, retry_at = NULL WHERE id = ?").run(taskId);
        this.store.addStep(taskId, { kind: "user", status: afterCard ? "queued" : "done", said }, now);
        if (task.status === "waiting") this.db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(taskId);
        return true;
      })
      .immediate();
  }

  private whileWorking<T>(taskId: string, otherwise: T, write: (task: Task) => T): T {
    return this.db
      .transaction(() => {
        const task = this.store.task(taskId);
        return task?.status === "working" ? write(task) : otherwise;
      })
      .immediate();
  }

  private reopen(taskId: string, now: number): void {
    this.db.query("UPDATE tasks SET status = 'working', reason = NULL, retry_at = NULL, ended_at = NULL, updated_at = ? WHERE id = ?").run(now, taskId);
    this.db.query("UPDATE task_steps SET attempts = 1 WHERE task_id = ? AND status = 'started'").run(taskId);
  }

  private touch(taskId: string, now: number): void {
    this.db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, taskId);
  }

  private closeStep(taskId: string, n: number, status: "done" | "unknown", output: StepText, now: number): void {
    this.db.query("UPDATE task_steps SET status = ?, output = ?, ended_at = ? WHERE task_id = ? AND n = ?").run(status, writeStepText(output), now, taskId, n);
    this.touch(taskId, now);
  }

  private end(taskId: string, status: "done" | "failed", reason: TaskFailure | null, now: number): void {
    this.resumedAfter.delete(taskId);
    this.db
      .query("UPDATE tasks SET status = ?1, reason = ?2, retry_at = NULL, updated_at = ?3, ended_at = ?3 WHERE id = ?4")
      .run(status, reason, now, taskId);
  }

  private goesRound(taskId: string, added: number): boolean {
    if (added === 0) return false;
    const resumedAfter = this.resumedAfter.get(taskId) ?? 0;
    const steps = this.store.steps(taskId);
    const calls = steps.slice(steps.findLastIndex((s) => s.kind === "user") + 1).filter((s) => s.kind === "tool" && s.n > resumedAfter);
    const latest = calls.slice(0, -added).slice(-ROUND_CALLS);
    if (latest.length < ROUND_CALLS) return false;
    const seen = new Map<string, { output: string | null; times: number }>();
    for (const step of latest) {
      const call = seen.get(callKey(step)) ?? { output: step.output, times: 0 };
      if (step.output === null || step.output !== call.output) return false;
      seen.set(callKey(step), { ...call, times: call.times + 1 });
    }
    if (![...seen.values()].every(({ times }) => times >= ROUND_REPEATS) || !calls.slice(-added).every((s) => seen.has(callKey(s)))) return false;
    if (!latest.some(sleeps)) return true;
    const before = calls.slice(0, -added);
    return before.length - 1 - before.findLastIndex((s) => seen.get(callKey(s))?.output !== s.output) >= MAX_POLLING_CALLS;
  }

  private isStuck(taskId: string, added: "model" | "tool" | undefined): boolean {
    if (added === undefined) return false;
    const count = added === "model" ? MAX_PROBLEMS : MAX_SAME_CALLS;
    const latest = this.store.steps(taskId).filter((s) => s.kind === added).slice(-count);
    if (latest.length < count) return false;
    if (added === "model") return latest.every((s) => readAnswerNote(s.input).problem !== undefined);
    return latest.every((s) => s.name === latest[0]!.name && s.input === latest[0]!.input);
  }
}

const sleeps = (step: TaskStep): boolean => step.name === "run_command" && /\bsleep\b/.test(step.input ?? "");

const callKey = (step: TaskStep): string => JSON.stringify([step.name, step.input]);

const afterOutsideText =
  (starts: "task" | "message", text: string, folder: string | null): Prepare =>
  () => ({ action: { kind: "start", starts, text, folder, outsideText: true }, target: "" });

export const couldNot = (err: unknown): string => `This did not work: ${err instanceof Error ? err.message : "unknown error"}`;
