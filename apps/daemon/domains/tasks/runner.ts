import type { TaskFailure, TaskPause, ThinkingLevel } from "@agentic/contracts";
import { complete, LOCAL_BUDGET_CHARS, REMOTE_BUDGET_CHARS, type ModelClient, type ModelEvent, type ModelThought, type ModelToolDef, type ToolSupport } from "../models/index.js";
import { INTERRUPTED, type Prepared, type Refused } from "./gate.js";
import type { LocalSlot } from "./local-slot.js";
import { answerProblem, refKey } from "./model-answer.js";
import type { MoveConsent } from "./move-consent.js";
import { planState, waitingForPlan, type PlanState } from "./plan-consent.js";
import { buildPrompt, resultLimit } from "./prompt.js";
import { couldNot, RunLog, type NewTask, type StepGate } from "./run-log.js";
import type { Task, TaskStep, TaskStore } from "./store.js";
import { DONE_BEFORE_CRASH, type StepText } from "./texts.js";
import type { TaskTool, ToolRun } from "./tool.js";

const RETRY_MS = [5_000, 30_000, 120_000];
const LAST_RETRY_MS = 600_000;
const LONGEST_NAP_MS = 30_000;
const MAX_WAITS_FOR_TOOL = 5;
const MAX_ANSWER_TOKENS = 8_192;
const MAX_KEPT_CHARS = resultLimit(REMOTE_BUDGET_CHARS);
const CUT_CONTEXT_CHARS_PER_TOKEN = 8;
const FOLDER_WAIT_MS = 2_000;

export interface TaskRunnerOptions {
  store: TaskStore;
  gate: StepGate;
  tools: (task: Task, signal: AbortSignal, onlyFor?: string) => readonly TaskTool[] | Promise<readonly TaskTool[]>;
  system: (task: Task) => string;
  model: (task: Task) => ModelClient | undefined;
  thinking?: () => ThinkingLevel | undefined;
  slot: LocalSlot;
  toolAway?: (name: string) => string | undefined;
  serverLabel?: (endpoint: string) => string | undefined;
  toolSupport?: (task: Task) => Promise<ToolSupport>;
  keyMissing?: (modelRef: string) => boolean;
  planConsent?: () => string | undefined;
  move?: Pick<MoveConsent, "asks" | "agree" | "forget">;
  overLimit?: (task: Task) => boolean;
  onChange?: (task: Task) => void;
  onEnd?: (taskId: string) => void;
  now?: () => number;
  nap?: (ms: number, signal: AbortSignal) => Promise<void>;
  folderWaitMs?: number;
}

type ModelErrorKind = Extract<ModelEvent, { type: "error" }>["kind"];

interface Run {
  abort: AbortController;
  again: boolean;
  ended: Promise<void>;
}

export class TaskRunner {
  private readonly log: RunLog;
  private readonly runs = new Map<string, Run>();
  private readonly pauses = new Map<string, { by: TaskPause; count: number; name?: string | undefined }>();
  private readonly waitsForFolder = new Map<string, string | undefined>();
  private readonly naps = new Map<string, AbortController>();
  private readonly now: () => number;
  private readonly nap: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly thoughts = new Map<string, Map<number, readonly ModelThought[]>>();
  private readonly gaveUpTool = new Set<string>();
  private closed = false;

  constructor(private readonly opts: TaskRunnerOptions) {
    this.log = new RunLog(opts.store, opts.gate);
    this.now = opts.now ?? Date.now;
    this.nap = opts.nap ?? nap;
  }

  recover(): void {
    this.planChanged();
    for (const id of this.log.workingIds()) this.wake(id);
  }

  create(task: NewTask): Task {
    const created = this.log.create(task, this.now());
    if (created.status === "working") this.wake(created.id);
    return created;
  }

  planChanged(): void {
    for (const task of waitingForPlan(this.opts.store)) {
      if (this.consentOf(task) !== "ask" && this.log.planSettled(task.id, this.now())) this.wake(task.id);
    }
  }

  waitsForLimit(task: Task): boolean {
    return task.status === "working" && this.opts.overLimit?.(task) === true;
  }

  limitChanged(): void {
    for (const [id, pause] of this.pauses) if (pause.by === "limit") this.naps.get(id)?.abort();
  }

  wake(taskId: string): void {
    const run = this.runs.get(taskId);
    if (run !== undefined && !run.abort.signal.aborted) run.again = true;
    else this.launch(taskId);
  }

  stop(taskId: string): boolean {
    const stopped = this.log.stop(taskId, this.now());
    if (stopped) {
      this.thoughts.delete(taskId);
      this.cancel(taskId);
      this.opts.onEnd?.(taskId);
    }
    return stopped;
  }

  resume(taskId: string, modelRef?: string | null): boolean {
    const resumed = this.log.resume(taskId, modelRef, this.now());
    if (resumed) {
      const task = this.opts.store.task(taskId);
      if (modelRef && task !== undefined) this.opts.move?.agree(taskId, this.opts.model(task));
      this.cancel(taskId);
      this.launch(taskId);
    }
    return resumed;
  }

  think(taskId: string, level: ThinkingLevel): boolean {
    return this.log.think(taskId, level);
  }

  useModel(taskId: string, modelRef: string): boolean {
    const before = this.opts.store.task(taskId)?.status;
    if (before === "stopped" || before === "failed") return this.resume(taskId, modelRef);
    this.log.useModel(taskId, modelRef, this.now());
    const task = this.opts.store.task(taskId);
    if (task === undefined) return false;
    this.opts.move?.agree(taskId, this.opts.model(task));
    if (task.status === "waiting") this.planChanged();
    if (task.status !== "working") return true;
    if (this.log.openStep(taskId)?.status === "started") {
      this.pauses.delete(taskId);
      this.naps.get(taskId)?.abort();
    } else {
      this.cancel(taskId);
      this.launch(taskId);
    }
    return true;
  }

  message(taskId: string, said: StepText, afterCard = false): boolean {
    const added = this.log.message(taskId, said, this.now(), afterCard);
    if (added) {
      if (!afterCard) this.pauses.delete(taskId);
      this.wake(taskId);
      this.naps.get(taskId)?.abort();
    }
    return added;
  }

  pausedBy(taskId: string): TaskPause | null {
    return this.waitsForFolder.has(taskId) ? "files" : (this.pauses.get(taskId)?.by ?? null);
  }

  awayFrom(taskId: string): string | undefined {
    return this.waitsForFolder.has(taskId) ? this.waitsForFolder.get(taskId) : this.pauses.get(taskId)?.name;
  }

  async close(): Promise<void> {
    this.closed = true;
    const runs = [...this.runs.values()];
    for (const run of runs) run.abort.abort();
    await Promise.all(runs.map((run) => run.ended));
  }

  private cancel(taskId: string): void {
    this.pauses.delete(taskId);
    this.gaveUpTool.delete(taskId);
    this.runs.get(taskId)?.abort.abort();
  }

  private launch(taskId: string): void {
    if (this.closed) return;
    const before = this.runs.get(taskId)?.ended ?? Promise.resolve();
    const run: Run = { abort: new AbortController(), again: false, ended: Promise.resolve() };
    this.runs.set(taskId, run);
    run.ended = before.then(() => this.drive(taskId, run));
  }

  private async drive(taskId: string, run: Run): Promise<void> {
    const { signal } = run.abort;
    try {
      do {
        run.again = false;
        try {
          while (!signal.aborted && (await this.advance(taskId, signal)));
        } catch (err) {
          console.error(`[tasks] a task stopped on an unexpected error: ${err instanceof Error ? err.name : "non-Error thrown"}`);
          await this.failAfterCrash(taskId, run);
        }
      } while (run.again && !signal.aborted);
    } finally {
      if (this.runs.get(taskId) === run) this.runs.delete(taskId);
    }
  }

  private async failAfterCrash(taskId: string, run: Run): Promise<void> {
    const { signal } = run.abort;
    run.again = false;
    for (let tries = 0; !signal.aborted && !run.again; tries++) {
      if (this.savedCrash(taskId)) return this.tellCrash(taskId);
      await this.rest(taskId, RETRY_MS[tries] ?? LONGEST_NAP_MS, signal);
    }
  }

  private savedCrash(taskId: string): boolean {
    try {
      this.log.fail(taskId, "crashing", this.now());
      this.pauses.delete(taskId);
      return true;
    } catch (err) {
      console.error(`[tasks] the failure could not be saved: ${err instanceof Error ? err.name : "non-Error thrown"}`);
      return false;
    }
  }

  private tellCrash(taskId: string): void {
    try {
      this.tell(taskId);
    } catch (err) {
      console.error(`[tasks] the news about a failure was not taken: ${err instanceof Error ? err.name : "non-Error thrown"}`);
    }
  }

  private async rest(taskId: string, ms: number, signal: AbortSignal): Promise<void> {
    const woken = new AbortController();
    this.naps.set(taskId, woken);
    try {
      await this.nap(Math.min(ms, LONGEST_NAP_MS), AbortSignal.any([signal, woken.signal]));
    } finally {
      this.naps.delete(taskId);
    }
  }

  private async advance(taskId: string, signal: AbortSignal): Promise<boolean> {
    const task = this.opts.store.task(taskId);
    if (task?.status !== "working") return false;
    if (this.waitsForLimit(task)) {
      this.pauses.set(taskId, { by: "limit", count: 0 });
      await this.rest(taskId, LONGEST_NAP_MS, signal);
      return true;
    }
    if (this.pausedBy(taskId) === "limit") this.pauses.delete(taskId);
    const step = this.log.openStep(taskId);
    const wait = step === undefined || step.kind === "tool" ? (task.retryAt ?? 0) - this.now() : 0;
    if (wait > 0) {
      await this.rest(taskId, wait, signal);
      return true;
    }
    const consent = this.consentOf(task);
    if (consent === "signed_out") return this.fail(taskId, "connection");
    if (consent === "ask") {
      this.log.waitForPlan(taskId, this.now());
      this.tell(taskId);
      return false;
    }
    const kept = this.keepModel(task);
    return step === undefined ? this.askModel(taskId, signal) : this.useTool(kept, step, signal);
  }

  private keepModel(task: Task): Task {
    const client = task.modelRef === null ? this.opts.model(task) : undefined;
    if (client === undefined) return task;
    this.log.keepModel(task.id, refKey(client.ref));
    return this.opts.store.task(task.id) ?? task;
  }

  private consentOf(task: Task): PlanState {
    const client = this.opts.model(task);
    if (this.opts.move?.asks(task, client) === true) return "ask";
    return planState(client, this.opts.planConsent?.());
  }

  private async useTool(task: Task, step: TaskStep, signal: AbortSignal): Promise<boolean> {
    const tool = (await this.opts.tools(task, signal, step.name ?? "")).find((t) => t.def.name === step.name);
    if (signal.aborted) return false;
    const away = tool === undefined && step.status !== "started" && !this.gaveUpTool.has(task.id) ? this.opts.toolAway?.(step.name ?? "") : undefined;
    if (away !== undefined) {
      if ((this.pauses.get(task.id)?.count ?? 0) < MAX_WAITS_FOR_TOOL) return this.pause(task.id, "away", away);
      this.gaveUpTool.add(task.id);
    }
    this.pauses.delete(task.id);
    if (this.consentOf(task) !== "free") return true;
    const prepared = tool === undefined ? undefined : await this.prepared(tool, step, signal);
    if (signal.aborted) return false;
    if (this.consentOf(task) !== "free") return true;
    const begun = this.log.begin(task.id, step.n, tool && prepared && { afterCrash: tool.afterCrash, prepare: () => prepared }, this.now());
    if (begun.do === "closed") return true;
    if (begun.do === "left" || tool === undefined) {
      if (!signal.aborted) this.tell(task.id);
      return false;
    }
    const maxChars = resultLimit(this.budget(task, undefined));
    const how: ToolRun = { action: begun.action, target: begun.target, maxChars, signal };
    let output: StepText;
    try {
      const work = begun.targetChanged && tool.afterCrash === "check" ? afterChange(tool, step) : tool.run(step, how);
      output = (await this.opening(tool, step, work, signal)) ?? { text: "" };
    } catch (err) {
      output = { text: couldNot(err) };
    }
    if (signal.aborted) {
      this.log.interrupted(task.id, step.n);
      return false;
    }
    this.log.finish(task.id, step.n, { ...output, text: keepable(output.text) }, this.now());
    return true;
  }

  private async prepared(tool: TaskTool, step: TaskStep, signal: AbortSignal): Promise<Prepared | Refused | undefined> {
    if (step.kind !== "tool" || (step.status === "started" && tool.afterCrash === "leave")) return { refused: INTERRUPTED };
    try {
      const prepared = tool.prepare(step);
      return prepared instanceof Promise ? await this.opening(tool, step, prepared, signal) : prepared;
    } catch (err) {
      return { refused: couldNot(err) };
    }
  }

  private async opening<T>(tool: TaskTool, step: TaskStep, work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    if (tool.opensFolder === undefined) return work;
    const stopped = Promise.withResolvers<undefined>();
    const stop = (): void => stopped.resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const late = setTimeout(() => this.waitsForFolder.set(step.taskId, tool.opensFolder?.(step)), this.opts.folderWaitMs ?? FOLDER_WAIT_MS);
    try {
      return await Promise.race([work, stopped.promise]);
    } finally {
      clearTimeout(late);
      this.waitsForFolder.delete(step.taskId);
      signal.removeEventListener("abort", stop);
    }
  }

  private async askModel(taskId: string, signal: AbortSignal): Promise<boolean> {
    const task = this.opts.store.task(taskId)!;
    const client = this.opts.model(task);
    if (client === undefined) return this.fail(taskId, "connection");
    if (!client.capabilities.tools) {
      const support = (await this.opts.toolSupport?.(task)) ?? "no";
      if (signal.aborted) return false;
      if (support === "unknown") return this.pause(taskId, "away", this.serverOf(client.ref));
      return support === "yes" || this.fail(taskId, "model");
    }
    const seen = this.opts.store.steps(taskId).length;
    const tools = (await this.opts.tools(task, signal)).map((t) => t.def);
    if (signal.aborted) return false;
    const release = client.ref.local ? await this.opts.slot.acquire(signal) : () => {};
    if (release === undefined) return false;
    try {
      if (signal.aborted) return false;
      if (this.opts.store.task(taskId)?.status !== "working" || this.log.openStep(taskId) !== undefined) return true;
      if (this.opts.store.steps(taskId).length !== seen) return true;
      if (this.consentOf(task) !== "free") return true;
      return await this.callModel(taskId, client, tools, signal);
    } finally {
      release();
    }
  }

  private async callModel(taskId: string, client: ModelClient, tools: ModelToolDef[], signal: AbortSignal): Promise<boolean> {
    const { store } = this.opts;
    const task = store.task(taskId)!;
    const system = this.opts.system(task);
    const steps = store.steps(taskId);
    const modelRef = refKey(client.ref);
    const budgetChars = this.budget(task, client);
    const thinking = task.thinking ?? this.opts.thinking?.();
    const thoughts = thinking === undefined || thinking === "quick" ? undefined : this.thoughts.get(taskId);
    const prompt = buildPrompt({ steps, modelRef, budgetChars, ...(thoughts ? { thoughts } : {}), fixedChars: system.length + JSON.stringify(tools).length });
    if (prompt === undefined) return this.fail(taskId, "context");

    const answer = await complete(client, { ...(thinking === undefined ? {} : { thinking }), system, cacheSystem: true, cacheMessages: true, messages: prompt.messages, tools, maxTokens: MAX_ANSWER_TOKENS }, signal);
    if (signal.aborted) return false;
    if (!answer.ok) return this.afterFailure(task, client, answer.kind, budgetChars, prompt.chars);
    this.pauses.delete(taskId);
    this.gaveUpTool.delete(taskId);
    const read = (answer.usage.inputTokens ?? 0) + (answer.usage.cacheReadTokens ?? 0) + (answer.usage.cacheWriteTokens ?? 0);
    if (client.ref.local && read > 0 && prompt.chars > read * CUT_CONTEXT_CHARS_PER_TOKEN) return this.fail(taskId, "context");
    const problem = answerProblem(answer, tools.map((t) => t.name));
    const seen = steps.at(-1)?.n ?? 0;
    this.log.answered(
      taskId,
      seen,
      { modelRef, text: answer.text, calls: answer.toolCalls, ...(problem ? { problem } : {}) },
      this.now(),
    );
    this.opts.move?.forget(taskId);
    if (answer.thoughts && !problem && store.step(taskId, seen + 1)?.kind === "model") this.keepThoughts(taskId, seen + 1, answer.thoughts);
    this.tell(taskId);
    return true;
  }

  private keepThoughts(taskId: string, step: number, thoughts: readonly ModelThought[]): void {
    const kept = this.thoughts.get(taskId) ?? new Map<number, readonly ModelThought[]>();
    this.thoughts.set(taskId, kept.set(step, thoughts));
  }

  private afterFailure(task: Task, { ref }: ModelClient, kind: ModelErrorKind, budgetChars: number, sentChars: number): boolean {
    if (kind === "auth") return this.fail(task.id, this.opts.keyMissing?.(refKey(ref)) === true ? "connection" : "key");
    if (kind === "no_credit") return this.fail(task.id, "credit");
    if (kind === "bad_request") return this.fail(task.id, "model");
    if (kind === "too_long") {
      let smaller = budgetChars;
      do smaller = Math.floor(smaller / 2);
      while (smaller >= sentChars);
      this.log.shrink(task.id, smaller, this.now());
      return true;
    }
    if (kind === "rate_limit") return this.pause(task.id, "busy");
    return ref.local ? this.pause(task.id, "away", this.serverOf(ref)) : this.pause(task.id, "offline");
  }

  private serverOf({ endpoint }: ModelClient["ref"]): string | undefined {
    return endpoint === undefined ? undefined : this.opts.serverLabel?.(endpoint);
  }

  private pause(taskId: string, by: TaskPause, name?: string): true {
    const count = this.pauses.get(taskId)?.count ?? 0;
    this.pauses.set(taskId, { by, count: count + 1, name });
    this.log.pause(taskId, this.now() + (RETRY_MS[count] ?? LAST_RETRY_MS), this.now());
    return true;
  }

  private budget(task: Task, client: ModelClient | undefined): number {
    const most = (client ?? this.opts.model(task))?.ref.local ? LOCAL_BUDGET_CHARS : REMOTE_BUDGET_CHARS;
    return Math.min(task.contextChars ?? most, most);
  }

  private fail(taskId: string, reason: TaskFailure): false {
    this.pauses.delete(taskId);
    this.log.fail(taskId, reason, this.now());
    this.tell(taskId);
    return false;
  }

  private tell(taskId: string): void {
    const task = this.opts.store.task(taskId);
    if (task?.status === "done" || task?.status === "failed") {
      this.thoughts.delete(taskId);
      this.opts.onEnd?.(taskId);
    }
    if (task !== undefined && task.status !== "working" && task.status !== "stopped") this.opts.onChange?.(task);
  }
}

async function afterChange(tool: TaskTool, step: TaskStep): Promise<StepText> {
  if (await tool.finished?.(step)) return { text: DONE_BEFORE_CRASH };
  return { text: "Not done: something else changed this in the meantime. Look at it again before you decide what to do." };
}

function keepable(output: string): string {
  if (output.length <= MAX_KEPT_CHARS) return output;
  return `${output.slice(0, MAX_KEPT_CHARS)}\n[the last ${output.length - MAX_KEPT_CHARS} characters were not kept]`;
}

function nap(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
