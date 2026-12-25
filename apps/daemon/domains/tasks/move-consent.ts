import type { TaskAnswerRequest, TaskCard } from "@agentic/contracts";
import { createHash } from "node:crypto";
import type { ModelClient, ModelRef } from "../models/index.js";
import { visibleName } from "./card.js";
import { refKey } from "./model-answer.js";
import type { PlanAnswered } from "./plan-consent.js";
import type { Task, TaskStore } from "./store.js";

type Client = Pick<ModelClient, "ref"> | undefined;

export interface MoveConsentDeps {
  store: TaskStore;
  wasLocal: (modelRef: string) => boolean;
  nameOf: (ref: ModelRef) => string;
}

export class MoveConsent {
  private readonly agreed = new Map<string, string>();

  constructor(private readonly deps: MoveConsentDeps) {}

  asks(task: Task, client: Client): boolean {
    if (client === undefined || client.ref.local || this.agreed.get(task.id) === refKey(client.ref)) return false;
    const last = this.deps.store.steps(task.id).findLast((s) => s.kind === "model")?.modelRef ?? null;
    return last !== null && this.deps.wasLocal(last);
  }

  agree(taskId: string, client: Client): void {
    if (client !== undefined) this.agreed.set(taskId, refKey(client.ref));
  }

  forget(taskId: string): void {
    this.agreed.delete(taskId);
  }

  card(task: Task, client: Client): TaskCard | null {
    if (task.status !== "waiting" || client === undefined || !this.asks(task, client)) return null;
    const hash = createHash("sha256").update(JSON.stringify(["move", task.id, refKey(client.ref)])).digest("hex");
    return { n: 1, hash, answers: ["deny", "task"], ask: { kind: "move", to: visibleName(this.deps.nameOf(client.ref)) } };
  }

  answer(task: Task, client: Client, { hash, answer }: TaskAnswerRequest): PlanAnswered | undefined {
    const card = this.card(task, client);
    if (card === null || card.hash !== hash) return undefined;
    if (!card.answers.includes(answer)) return "not_offered";
    if (answer === "deny") return "later";
    this.agree(task.id, client);
    return "allowed";
  }
}
