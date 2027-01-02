import type { NoTasks, TaskModel } from "@agentic/contracts";
import type { ModelClient, ToolSupport } from "../models/index.js";
import { comparable } from "./look-up.js";
import { refKey } from "./model-answer.js";
import { planState } from "./plan-consent.js";

export interface NamedModelDeps {
  models: () => readonly TaskModel[];
  whyNot: (modelRef: string) => NoTasks | undefined;
  client: (modelRef: string) => ModelClient | undefined;
  keyMissing: (modelRef: string) => boolean;
  toolSupport: (modelRef: string) => Promise<ToolSupport>;
}

const NO_TASKS: Record<NoTasks, string> = {
  paused: "The user paused this AI. They can resume it in Settings, Models.",
  off: "The user does not let this AI do background tasks. They can change that in Settings, Models.",
};

export type NamedModel = { ok: true; model: TaskModel } | { ok: false; why: string; fits: readonly TaskModel[] };

export const aiText = ({ name, service, local }: Pick<TaskModel, "name" | "service" | "local">): string =>
  `${name}${service === null ? "" : ` from ${service}`}${local ? ", on this Mac" : ""}`;

export function saysModel(said: string, { name }: Pick<TaskModel, "name">): boolean {
  const words = (text: string): string => ` ${comparable(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== "").join(" ")} `;
  return words(name).trim() !== "" && words(said).includes(words(name));
}

export const tasksMayUse = (deps: Pick<NamedModelDeps, "models" | "whyNot">): TaskModel[] => deps.models().filter((m) => deps.whyNot(m.ref) === undefined);

export const restingModels = (deps: Pick<NamedModelDeps, "models" | "whyNot">): { ai: string; why: string }[] =>
  deps.models().flatMap((m) => {
    const not = deps.whyNot(m.ref);
    return not === undefined ? [] : [{ ai: aiText(m), why: NO_TASKS[not] }];
  });

export type UsualModel = { client: ModelClient; ref: string; isMain: boolean } | "connection" | "none_allowed";

export function usualModel(deps: Omit<NamedModelDeps, "toolSupport">, main: ModelClient | undefined): UsualModel {
  if (main === undefined) return "connection";
  const mainRef = refKey(main.ref);
  if (deps.whyNot(mainRef) === undefined) return { client: main, ref: mainRef, isMain: true };
  const allowed = tasksMayUse(deps);
  if (allowed.length === 0) return "none_allowed";
  const connected = allowed.flatMap(({ ref }) => {
    const client = deps.client(ref);
    return client === undefined || planState(client, undefined) === "signed_out" ? [] : [{ client, ref, isMain: false }];
  });
  const keyed = connected.filter(({ ref }) => !deps.keyMissing(ref));
  return keyed.find(({ client }) => client.capabilities.tools) ?? keyed[0] ?? connected[0] ?? "connection";
}

export async function namedModel(deps: NamedModelDeps, asked: string): Promise<NamedModel> {
  const all = deps.models();
  const others = (but?: string): TaskModel[] => tasksMayUse(deps).filter((m) => m.ref !== but);
  const same = (text: string): boolean => comparable(text).trim() === comparable(asked).trim();
  const called = (m: TaskModel): boolean => [m.name, aiText(m), aiText({ ...m, local: false })].some(same);
  const byRef = all.filter((m) => m.ref === asked);
  const found = byRef.length > 0 ? byRef : all.filter(called);
  const [model] = found;
  if (model === undefined) return { ok: false, why: "This is not one of the user's AI models for tasks.", fits: others() };
  if (found.length > 1) {
    const fits = found.filter((m) => deps.whyNot(m.ref) === undefined);
    if (fits.length > 1) return { ok: false, why: "Several of the user's AI models have this name. Ask which one.", fits };
    if (fits.length === 1) return { ok: false, why: "Several of the user's AI models have this name, and only one of them may do tasks now. Ask if they mean that one.", fits };
    return { ok: false, why: "None of the AI models with this name may do background tasks now. The user can change that in Settings, Models.", fits: others() };
  }
  const why = await notReady(deps, model.ref);
  return why === undefined ? { ok: true, model } : { ok: false, why, fits: others(model.ref) };
}

export async function notReady(deps: NamedModelDeps, ref: string): Promise<string | undefined> {
  const not = deps.whyNot(ref);
  if (not !== undefined) return NO_TASKS[not];
  const client = deps.client(ref);
  if (client === undefined || planState(client, undefined) === "signed_out") return "This AI is not connected now.";
  if (deps.keyMissing(ref)) return "The service of this AI has no key in Engine.";
  if (client.capabilities.tools || (await deps.toolSupport(ref)) !== "no") return undefined;
  return "This AI cannot use tools, and a task needs them.";
}
