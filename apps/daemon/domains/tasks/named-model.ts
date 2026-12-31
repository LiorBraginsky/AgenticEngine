import type { TaskModel } from "@agentic/contracts";
import type { ModelClient, ToolSupport } from "../models/index.js";
import { comparable } from "./look-up.js";
import { planState } from "./plan-consent.js";

export interface NamedModelDeps {
  models: () => readonly TaskModel[];
  client: (modelRef: string) => ModelClient | undefined;
  keyMissing: (modelRef: string) => boolean;
  toolSupport: (modelRef: string) => Promise<ToolSupport>;
}

export type NamedModel = { ok: true; model: TaskModel } | { ok: false; why: string; fits: readonly TaskModel[] };

export const aiText = ({ name, service, local }: Pick<TaskModel, "name" | "service" | "local">): string =>
  `${name}${service === null ? "" : ` from ${service}`}${local ? ", on this Mac" : ""}`;

export function saysModel(said: string, { name, service }: TaskModel): boolean {
  const words = (text: string): string => ` ${comparable(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== "").join(" ")} `;
  return [name, service ?? ""].some((text) => words(text).trim() !== "" && words(said).includes(words(text)));
}

export async function namedModel(deps: NamedModelDeps, asked: string): Promise<NamedModel> {
  const all = deps.models();
  const same = (text: string): boolean => comparable(text).trim() === comparable(asked).trim();
  const called = (m: TaskModel): boolean => [m.name, aiText(m), aiText({ ...m, local: false })].some(same);
  const byRef = all.filter((m) => m.ref === asked);
  const found = byRef.length > 0 ? byRef : all.filter(called);
  const [model] = found;
  if (model === undefined) return { ok: false, why: "This is not one of the user's AI models for tasks.", fits: all };
  if (found.length > 1) return { ok: false, why: "Several of the user's AI models have this name. Ask which one.", fits: found };
  const why = await notReady(deps, model.ref);
  return why === undefined ? { ok: true, model } : { ok: false, why, fits: all.filter((m) => m !== model) };
}

async function notReady(deps: NamedModelDeps, ref: string): Promise<string | undefined> {
  const client = deps.client(ref);
  if (client === undefined || planState(client, undefined) === "signed_out") return "This AI is not connected now.";
  if (deps.keyMissing(ref)) return "The service of this AI has no key in Engine.";
  if (client.capabilities.tools || (await deps.toolSupport(ref)) !== "no") return undefined;
  return "This AI cannot use tools, and a task needs them.";
}
