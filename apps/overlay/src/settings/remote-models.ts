import { DataRetention, KeyProblem, type RemoteModelEntry } from "@agentic/contracts";
import { clientOf, timeoutOf, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h } from "./dom.js";
import type { SetupFields } from "./setup-fields.js";
import { modelList, type ModelList } from "./model-list.js";

export type RemoteModel = RemoteModelEntry;

const ID = /^[A-Za-z0-9._/:-]{1,200}$/;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

function entry(m: unknown): RemoteModel | undefined {
  const o = m as Partial<Record<keyof RemoteModel, unknown>> | null;
  if (o === null || typeof o !== "object" || typeof o.id !== "string" || !ID.test(o.id)) return undefined;
  const numbers = { contextTokens: num(o.contextTokens), inPrice: num(o.inPrice), outPrice: num(o.outPrice), created: num(o.created) };
  return {
    id: o.id,
    name: typeof o.name === "string" ? o.name : o.id,
    free: o.free === true,
    ...(typeof o.maker === "string" ? { maker: o.maker } : {}),
    ...(o.images === true ? { images: true } : {}),
    ...(Object.fromEntries(Object.entries(numbers).filter(([, v]) => v !== undefined)) as Partial<Record<keyof typeof numbers, number>>),
  };
}

export interface KeyTrouble {
  kind: KeyProblem;
  otherKey?: string;
}

export interface ServiceState {
  retention: DataRetention | undefined;
  trouble: KeyTrouble | undefined;
}

export const NOTHING_KNOWN: ServiceState = { retention: undefined, trouble: undefined };

export interface ServiceModels extends ServiceState {
  models: RemoteModel[];
}

type ListSource = { endpoint: string } | { provider: string };

async function askForList(api: SettingsApiDeps, from: ListSource): Promise<{ models: unknown[]; retention?: unknown; trouble?: KeyTrouble } | null> {
  const sent = await clientOf(api).send("settings.remote-models", { query: from }, { timeoutMs: Math.max(15_000, timeoutOf(api).timeoutMs ?? 0), read: (res): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) });
  if (sent.kind !== "response" || !sent.ok) return null;
  const body = sent.value as { reachable?: unknown; models?: unknown; retention?: unknown; reason?: unknown; otherKey?: unknown } | undefined;
  const kind = body?.reachable === false ? KeyProblem.safeParse(body.reason).data : undefined;
  if (kind !== undefined) return { models: [], trouble: { kind, ...(typeof body?.otherKey === "string" ? { otherKey: body.otherKey } : {}) } };
  if (body?.reachable !== true || !Array.isArray(body.models)) return null;
  return { models: body.models, retention: body.retention };
}

export async function fetchServiceModels(api: SettingsApiDeps, from: ListSource): Promise<ServiceModels | null> {
  const list = await askForList(api, from);
  return list && { models: list.models.flatMap((m) => entry(m) ?? []), retention: DataRetention.safeParse(list.retention).data, trouble: list.trouble };
}

export async function fetchRemoteModels(api: SettingsApiDeps, from: ListSource): Promise<RemoteModel[] | null> {
  const list = await fetchServiceModels(api, from);
  return list === null || list.trouble !== undefined ? null : list.models;
}

export async function fetchServiceState(api: SettingsApiDeps, provider: string): Promise<ServiceState> {
  const list = await fetchServiceModels(api, { provider });
  return { retention: list?.retention, trouble: list?.trouble };
}

export interface RemotePickerOptions {
  fields: SetupFields;
  models: readonly RemoteModel[];
  suggested: readonly string[];
  selected?: string | undefined;
  inUse?: string | undefined;
  tools: boolean | undefined;
  hint: string;
  onResize?: () => void;
}

export function remoteModelPicker(o: RemotePickerOptions): { nodes: Node[]; picked: () => { model: string; tools: boolean | undefined } } {
  const { row: check, box } = o.fields.yes("remote-tools", "This model can use Engine's tools", o.tools === true);
  const warning = h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING });
  const free = h("p", { className: "hint", attrs: { "data-note": "free" }, text: "Free models may keep what you send them." });
  const asksForTools = (id: string): boolean => o.tools !== undefined && !o.suggested.includes(id);
  const sync = (id: string): void => {
    check.hidden = !asksForTools(id);
    warning.hidden = !asksForTools(id) || !box.checked;
    free.hidden = o.models.find((m) => m.id === id)?.free !== true;
  };
  const list: ModelList = modelList({
    fields: o.fields,
    models: o.models,
    suggested: o.suggested,
    selected: o.selected,
    inUse: o.inUse,
    onChange: (id) => {
      box.checked = false;
      sync(id);
    },
    ...(o.onResize ? { onResize: o.onResize } : {}),
  });
  box.addEventListener("change", () => {
    sync(list.value());
    o.onResize?.();
  });
  sync(list.value());
  return {
    nodes: [h("p", { className: "hint", text: o.hint }), ...list.nodes, check, warning, free],
    picked: () => ({ model: list.value(), tools: asksForTools(list.value()) ? box.checked : undefined }),
  };
}
