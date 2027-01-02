import { THINKING_LEVELS, type TaskAnswer, type TaskFailure, type TaskStatus, type TaskStepKind, type TaskStepStatus, type ThinkingLevel } from "@agentic/contracts";
import type { Database } from "@agentic/kernel";
import { prepareTaskTables } from "./schema.js";
import { DONE_BEFORE_CRASH, writeStepText, type StepText } from "./texts.js";

export interface EndedTask {
  title: string;
  state: TaskStatus;
  endedAt: number;
}

export interface Task {
  id: string;
  threadId: string;
  title: string;
  status: TaskStatus;
  reason: TaskFailure | null;
  modelRef: string | null;
  contextChars: number | null;
  thinking: ThinkingLevel | null;
  retryAt: number | null;
  result: string | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
}

export interface TaskStep {
  taskId: string;
  n: number;
  kind: TaskStepKind;
  status: TaskStepStatus;
  name: string | null;
  callId: string | null;
  input: string | null;
  output: string | null;
  ask: string | null;
  askHash: string | null;
  answer: TaskAnswer | null;
  attempts: number;
  modelRef: string | null;
  createdAt: number;
  endedAt: number | null;
}

export type MadeStep = Pick<TaskStep, "taskId" | "kind" | "status" | "name" | "input" | "output">;

interface PersonStep {
  kind: "user";
  status: TaskStepStatus;
  said: StepText;
}

interface WorkStep {
  kind: Exclude<TaskStepKind, "user">;
  status: TaskStepStatus;
  name?: string;
  callId?: string;
  input?: string;
  output?: string;
  modelRef?: string;
}

export type NewStep = PersonStep | WorkStep;

const TASK_COLUMNS = `id, thread_id AS threadId, title, status, reason, model_ref AS modelRef, context_chars AS contextChars,
  retry_at AS retryAt, result, created_at AS createdAt, updated_at AS updatedAt, ended_at AS endedAt,
  CASE WHEN thinking IN (${THINKING_LEVELS.map((level) => `'${level}'`).join(",")}) THEN thinking END AS thinking`;
const STEP_COLUMNS = `task_id AS taskId, n, kind, status, name, call_id AS callId, input, output, ask, ask_hash AS askHash, answer,
  attempts, model_ref AS modelRef, created_at AS createdAt, ended_at AS endedAt`;

export class TaskStore {
  private constructor(readonly db: Database) {}

  static open(db: Database): TaskStore | undefined {
    return prepareTaskTables(db) ? new TaskStore(db) : undefined;
  }

  create(task: { threadId: string; title: string; modelRef?: string; thinking?: ThinkingLevel }, brief: StepText, now: number, briefStatus: "done" | "queued" = "done"): Task {
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      this.db
        .query("INSERT INTO tasks (id, thread_id, title, status, model_ref, thinking, created_at, updated_at) VALUES (?, ?, ?, 'working', ?, ?, ?, ?)")
        .run(id, task.threadId, task.title, task.modelRef ?? null, task.thinking ?? null, now, now);
      this.addStep(id, { kind: "user", status: briefStatus, said: brief }, now);
    })();
    return this.task(id)!;
  }

  task(id: string): Task | undefined {
    return (this.db.query(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?`).get(id) as Task | null) ?? undefined;
  }

  tasks(statuses: readonly TaskStatus[], limit: number, skip = 0): Task[] {
    return this.db
      .query(`SELECT ${TASK_COLUMNS} FROM tasks WHERE status IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`)
      .all(JSON.stringify(statuses), limit, skip) as Task[];
  }

  count(statuses: readonly TaskStatus[]): number {
    return (this.db.query("SELECT count(*) AS n FROM tasks WHERE status IN (SELECT value FROM json_each(?))").get(JSON.stringify(statuses)) as { n: number }).n;
  }

  names(): Pick<Task, "id" | "title">[] {
    return this.db.query("SELECT id, title FROM tasks ORDER BY updated_at DESC, id").all() as Pick<Task, "id" | "title">[];
  }

  madeBy(taskIds: readonly string[]): Map<string, MadeStep[]> {
    const steps = this.db
      .query(
        `SELECT task_id AS taskId, kind, status, name, output, CASE WHEN kind = 'user' OR output = ? THEN input END AS input FROM task_steps
         WHERE task_id IN (SELECT value FROM json_each(?)) AND (kind IN ('user','model') OR name = 'write_file') ORDER BY task_id, n`,
      )
      .all(writeStepText({ text: DONE_BEFORE_CRASH }), JSON.stringify(taskIds)) as MadeStep[];
    return Map.groupBy(steps, (s) => s.taskId);
  }

  endedBetween(fromMs: number, toMs: number): EndedTask[] {
    return this.db
      .query(
        `SELECT title, status AS state, ended_at AS endedAt FROM tasks
         WHERE status IN ('done','failed','stopped') AND ended_at >= ? AND ended_at < ?
           AND NOT EXISTS (SELECT 1 FROM task_steps WHERE task_id = tasks.id AND n = 1 AND (answer = 'deny' OR status IN ('queued','waiting')))
         ORDER BY ended_at, id`,
      )
      .all(fromMs, toMs) as EndedTask[];
  }

  steps(taskId: string): TaskStep[] {
    return this.db.query(`SELECT ${STEP_COLUMNS} FROM task_steps WHERE task_id = ? ORDER BY n`).all(taskId) as TaskStep[];
  }

  openSteps(taskId: string): TaskStep[] {
    return this.db
      .query(`SELECT ${STEP_COLUMNS} FROM task_steps WHERE task_id = ? AND status IN ('queued','waiting','started') ORDER BY n`)
      .all(taskId) as TaskStep[];
  }

  endedNotAllowed({ id, status }: Pick<Task, "id" | "status">): boolean {
    if (status !== "done") return false;
    const last = this.db
      .query(
        `SELECT kind, answer FROM task_steps WHERE task_id = ? AND (kind = 'tool' OR (kind = 'user' AND answer IS NOT 'deny'))
         ORDER BY coalesce(ended_at, created_at) DESC, n DESC LIMIT 1`,
      )
      .get(id) as Pick<TaskStep, "kind" | "answer"> | null;
    return last?.kind === "tool" && last.answer === "deny";
  }

  step(taskId: string, n: number): TaskStep | undefined {
    return (this.db.query(`SELECT ${STEP_COLUMNS} FROM task_steps WHERE task_id = ? AND n = ?`).get(taskId, n) as TaskStep | null) ?? undefined;
  }

  addStep(taskId: string, step: NewStep, now: number): number | undefined {
    const { name, callId, input, output, modelRef }: Partial<WorkStep> = step.kind === "user" ? { input: writeStepText(step.said) } : step;
    const added = this.db
      .query(
        `INSERT INTO task_steps (task_id, n, kind, status, name, call_id, input, output, model_ref, created_at, ended_at)
         SELECT $task, (SELECT coalesce(max(n), 0) + 1 FROM task_steps WHERE task_id = $task),
                $kind, $status, $name, $callId, $input, $output, $modelRef, $now, CASE $status WHEN 'done' THEN $now END
          WHERE EXISTS (SELECT 1 FROM tasks WHERE id = $task AND status = 'working')
         RETURNING n`,
      )
      .get({
        $task: taskId,
        $kind: step.kind,
        $status: step.status,
        $name: name ?? null,
        $callId: callId ?? null,
        $input: input ?? null,
        $output: output ?? null,
        $modelRef: modelRef ?? null,
        $now: now,
      }) as { n: number } | null;
    return added?.n;
  }
}
