import { clientOf, timeoutOf, type SettingsApiDeps } from "./api.js";
import { modelList } from "./model-list.js";
import type { SetupFields } from "./setup-fields.js";
import type { LocalServerEntry } from "./types.js";

export type LocalModels = { reachable: true; models: string[]; skipped: number } | { reachable: false; reason: string };
export interface LocalFound {
  server: LocalServerEntry;
  result: LocalModels;
}

export const ENGINE_LOCAL_SERVER = "engine";
export const USABLE_MODEL_ID = /^[A-Za-z0-9._/:-]+$/;

export async function fetchLocalModels(api: SettingsApiDeps, endpoint: string): Promise<LocalModels> {
  const sent = await clientOf(api).send(
    "settings.local-models",
    { query: { endpoint } },
    { ...timeoutOf(api), read: (res): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) },
  );
  if (sent.kind !== "response" && sent.kind !== "unreadable") return { reachable: false, reason: "engine" };
  if (!sent.ok) return { reachable: false, reason: sent.status === 401 ? "unauthorized" : "engine" };
  if (sent.kind === "unreadable") return { reachable: false, reason: "engine" };
  const body = sent.value;
  if (typeof body === "object" && body !== null) {
    const o = body as Record<string, unknown>;
    if (o["reachable"] === true && Array.isArray(o["models"])) {
      const all = o["models"].filter((m): m is string => typeof m === "string");
      const models = all.filter((m) => USABLE_MODEL_ID.test(m));
      return { reachable: true, models, skipped: all.length - models.length };
    }
    if (o["reachable"] === false) return { reachable: false, reason: typeof o["reason"] === "string" ? o["reason"] : "unreachable" };
  }
  return { reachable: false, reason: "engine" };
}

export function findLocalModels(api: SettingsApiDeps, servers: readonly LocalServerEntry[]): Promise<LocalFound[]> {
  return Promise.all(servers.map(async (server) => ({ server, result: await fetchLocalModels(api, server.name) })));
}

const list = (labels: readonly string[]): string => (labels.length < 2 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} or ${labels.at(-1) ?? ""}`);

export function localProblem(found: readonly LocalFound[], single: (r: Extract<LocalModels, { reachable: false }>) => string): string | null {
  const up = found.filter((f): f is LocalFound & { result: Extract<LocalModels, { reachable: true }> } => f.result.reachable);
  if (up.some((f) => f.result.models.length > 0)) return null;
  if (up.length === 0) {
    const first = found[0]?.result;
    if (found.length === 1 && first !== undefined && !first.reachable) return single(first);
    const engine = found.every((f) => !f.result.reachable && (f.result.reason === "engine" || f.result.reason === "unauthorized"));
    if (engine) return "Engine unreachable — is it running?";
    return `No model app is running on this Mac. Engine looked for ${list(found.map((f) => f.server.label))}: open one, then check again.`;
  }
  if (up.some((f) => f.result.skipped > 0)) return `${list(up.map((f) => f.server.label))} has models with names Engine can't use. Pick a model in General → Advanced → A model for each job.`;
  return `${list(up.map((f) => f.server.label))} is running but has no models yet.`;
}

export function localModelPicker(found: readonly LocalFound[], current: string | null, fields: SetupFields, onResize?: () => void): { nodes: Node[]; picked: () => { server: string; model: string } } {
  const several = found.filter((f) => f.result.reachable && f.result.models.length > 0).length > 1;
  const models = found.flatMap((f) => (f.result.reachable ? f.result.models.map((m) => ({ id: `${m}@${f.server.name}`, name: m, ...(several ? { note: f.server.label } : {}) })) : []));
  const list = modelList({ models, fields, ...(current !== null ? { selected: current } : {}), ...(onResize ? { onResize } : {}) });
  return {
    nodes: list.nodes,
    picked: () => {
      const id = list.value();
      const at = id.lastIndexOf("@");
      return { server: id.slice(at + 1), model: id.slice(0, at) };
    },
  };
}
