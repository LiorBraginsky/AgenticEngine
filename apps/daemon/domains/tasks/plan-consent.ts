import type { TaskAnswerRequest, TaskCard } from "@agentic/contracts";
import { createHash } from "node:crypto";
import type { ModelClient } from "../models/index.js";
import { visibleName } from "./card.js";
import type { AnswerRefusal } from "./gate.js";
import type { Task, TaskStore } from "./store.js";

type Client = Pick<ModelClient, "taskPlan"> | undefined;

export type PlanState = "free" | "ask" | "signed_out";

export function planState(client: Client, consent: string | undefined): PlanState {
  if (client?.taskPlan === undefined) return "free";
  const signInId = client.taskPlan.signInId();
  if (signInId === undefined) return "signed_out";
  return signInId === consent ? "free" : "ask";
}

const asksForStep = (store: TaskStore, taskId: string): boolean => store.openSteps(taskId).some((s) => s.status === "waiting" && s.answer === null);

export function waitingForPlan(store: TaskStore): Task[] {
  return store.tasks(["waiting"], -1).filter((t) => !asksForStep(store, t.id));
}

export function planCard(store: TaskStore, task: Task, client: Client): TaskCard | null {
  if (task.status !== "waiting" || client?.taskPlan === undefined || asksForStep(store, task.id)) return null;
  const plan = visibleName(client.taskPlan.name);
  const hash = createHash("sha256").update(JSON.stringify(["plan", task.id, plan])).digest("hex");
  return { n: 1, hash, answers: ["deny", "always"], ask: { kind: "plan", plan } };
}

export interface PlanAnswerDeps {
  store: TaskStore;
  model: (task: Task) => Client;
  save: (signInId: string) => boolean;
}

export type PlanAnswered = "allowed" | "later" | AnswerRefusal | "not_saved";

export function answerPlan({ store, model, save }: PlanAnswerDeps, taskId: string, { hash, answer }: TaskAnswerRequest): PlanAnswered | undefined {
  const task = store.task(taskId);
  if (task === undefined) return undefined;
  const client = model(task);
  const card = planCard(store, task, client);
  if (card === null || card.hash !== hash) return undefined;
  if (!card.answers.includes(answer)) return "not_offered";
  if (answer === "deny") return "later";
  const signInId = client?.taskPlan?.signInId();
  if (signInId === undefined) return "changed";
  return save(signInId) ? "allowed" : "not_saved";
}
