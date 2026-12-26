import type { TaskAnswerRequest, TaskCard } from "@agentic/contracts";
import { createHash } from "node:crypto";
import type { ModelClient, ModelRef } from "../models/index.js";
import { visibleName } from "./card.js";
import { refKey } from "./model-answer.js";
import type { PlanAnswered } from "./plan-consent.js";
import type { Task, TaskStore } from "./store.js";

type Client = Pick<ModelClient, "ref"> | undefined;

function serviceOf(modelRef: string): string {
  const endpoint = modelRef.lastIndexOf("@");
  return `${modelRef.slice(0, modelRef.indexOf(":"))}${endpoint < 0 ? "" : modelRef.slice(endpoint)}`;
}

export interface MoveConsentDeps {
  store: TaskStore;
  wasLocal: (modelRef: string) => boolean;
  nameOf: (ref: ModelRef) => string;
}

export class MoveConsent {
  private readonly agreed = new Map<string, string>();

  constructor(private readonly deps: MoveConsentDeps) {}

  asks(task: Task, client: Client): boolean {
    if (client === undefined || client.ref.local) return false;
    const service = serviceOf(refKey(client.ref));
    if (this.agreed.get(task.id) === service) return false;
    const answeredBy = this.deps.store.steps(task.id).flatMap((s) => (s.kind === "model" && s.modelRef !== null ? [s.modelRef] : []));
    const local = new Set([...new Set(answeredBy)].filter((ref) => this.deps.wasLocal(ref)));
    const lastLocal = answeredBy.findLastIndex((ref) => local.has(ref));
    return lastLocal >= 0 && !answeredBy.slice(lastLocal + 1).some((ref) => serviceOf(ref) === service);
  }

  agree(taskId: string, client: Client): void {
    if (client !== undefined) this.agreed.set(taskId, serviceOf(refKey(client.ref)));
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
