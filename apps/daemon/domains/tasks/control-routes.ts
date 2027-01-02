import { TaskContinueRequest, TaskMessageRequest, TaskThinkingRequest, type TaskRefusal, type TaskReply, type TaskRow } from "@agentic/contracts";
import { readJsonBody, type Handler } from "@agentic/kernel";
import { addressesIn } from "./addresses.js";
import type { TaskRunner } from "./runner.js";
import type { TaskStore } from "./store.js";

const MAX_BODY_BYTES = 64 * 1024;

export interface ControlRoutesDeps {
  store: TaskStore;
  runner: TaskRunner;
  row: (taskId: string) => TaskRow;
  knowsModel: (modelRef: string) => boolean;
  mayGoOn: (taskId: string, model?: string | null) => boolean;
}

type Refused = TaskRefusal["error"];
const STATUS: Partial<Record<Refused, number>> = { not_found: 404, no_file: 404, not_opened: 500, too_large: 413, wrong_status: 409 };
export const refusal = (error: Refused): Response => Response.json({ error } satisfies TaskRefusal, { status: STATUS[error] ?? 400 });

function change<T>(deps: ControlRoutesDeps, schema: { safeParse: (value: unknown) => { data?: T | undefined } }, act: (taskId: string, body: T) => Refused | undefined): Handler {
  return async (req, { params }) => {
    const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES, whenEmpty: {} });
    if (!read.ok) return refusal(read.error === "too_large" ? "too_large" : "bad_body");
    const id = params.id ?? "";
    if (deps.store.task(id) === undefined) return refusal("not_found");
    const { data } = schema.safeParse(read.body);
    const refused = data === undefined ? "bad_body" : act(id, data);
    return refused === undefined ? Response.json({ task: deps.row(id) } satisfies TaskReply) : refusal(refused);
  };
}

export function stopRoute({ store, runner, row }: ControlRoutesDeps): Handler {
  return (_req, { params }) => {
    const id = params.id ?? "";
    if (store.task(id) === undefined) return refusal("not_found");
    return runner.stop(id) ? Response.json({ task: row(id) } satisfies TaskReply) : refusal("wrong_status");
  };
}

export const continueRoute = (deps: ControlRoutesDeps): Handler =>
  change(deps, TaskContinueRequest, (id, { model }) => {
    if (model && !deps.knowsModel(model)) return "unknown_model";
    if (!deps.mayGoOn(id, model)) return "unknown_model";
    return (model ? deps.runner.useModel(id, model) : deps.runner.resume(id, model)) ? undefined : "wrong_status";
  });

export const thinkingRoute = (deps: ControlRoutesDeps): Handler =>
  change(deps, TaskThinkingRequest, (id, { thinking }) => (deps.runner.think(id, thinking) ? undefined : "wrong_status"));

export const messageRoute = (deps: ControlRoutesDeps): Handler =>
  change(deps, TaskMessageRequest, (id, { text }) => {
    if (!deps.mayGoOn(id)) return "unknown_model";
    deps.runner.message(id, { text, urls: addressesIn(text) });
    return undefined;
  });
