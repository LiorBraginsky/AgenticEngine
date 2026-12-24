import { TaskAnswerRequest, type TaskRefusal, type TaskReply, type TaskRow } from "@agentic/contracts";
import { readJsonBody, type Handler } from "@agentic/kernel";
import type { AnswerRefusal, Gate } from "./gate.js";
import type { PlanAnswered } from "./plan-consent.js";

const MAX_BODY_BYTES = 4 * 1024;
const STATUS: Record<AnswerRefusal | "not_saved", number> = { not_saved: 500, not_found: 404, not_waiting: 409, changed: 409, not_offered: 400 };

export interface AnswerRouteDeps {
  gate: Gate;
  row: (taskId: string) => TaskRow;
  allowTool: (connectorId: string, tool: string) => Promise<void>;
  onAnswered: (taskId: string) => void;
  plan?: { answer: (taskId: string, request: TaskAnswerRequest) => PlanAnswered | undefined; changed: () => void };
  now?: () => number;
}

const refuse = (error: TaskRefusal["error"], status: number): Response => Response.json({ error } satisfies TaskRefusal, { status });

export function answerRoute(deps: AnswerRouteDeps): Handler {
  return async (req, { params }) => {
    const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
    if (!read.ok) return read.error === "too_large" ? refuse("too_large", 413) : refuse("bad_body", 400);
    const body = TaskAnswerRequest.safeParse(read.body);
    if (!body.success) return refuse("bad_body", 400);
    const id = params.id ?? "";
    const plan = deps.plan?.answer(id, body.data);
    if (plan !== undefined) {
      if (plan === "allowed" || plan === "changed") deps.plan?.changed();
      return plan === "allowed" || plan === "later" ? Response.json({ task: deps.row(id) } satisfies TaskReply) : refuse(plan, STATUS[plan]);
    }
    const answered = deps.gate.answer(id, body.data, (deps.now ?? Date.now)());
    if (answered.ok || answered.error === "changed") deps.onAnswered(id);
    if (!answered.ok) return refuse(answered.error, STATUS[answered.error]);
    if (answered.allowTool !== undefined) await deps.allowTool(answered.allowTool.connectorId, answered.allowTool.tool);
    return Response.json({ task: deps.row(id) } satisfies TaskReply);
  };
}
