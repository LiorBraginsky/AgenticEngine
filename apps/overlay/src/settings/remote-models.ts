import type { RemoteModelEntry } from "@agentic/contracts";
import { clientOf, timeoutOf, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h } from "./dom.js";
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

export async function fetchRemoteModels(api: SettingsApiDeps, endpoint: string): Promise<RemoteModel[] | null> {
  const sent = await clientOf(api).send("settings.remote-models", { query: { endpoint } }, { timeoutMs: Math.max(15_000, timeoutOf(api).timeoutMs ?? 0), read: (res): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) });
  if (sent.kind !== "response" || !sent.ok) return null;
  const body = sent.value as { reachable?: unknown; models?: unknown } | undefined;
  if (body?.reachable !== true || !Array.isArray(body.models)) return null;
  return body.models.flatMap((m: unknown) => entry(m) ?? []);
}

export interface RemotePickerOptions {
  models: readonly RemoteModel[];
  suggested: readonly string[];
  selected?: string | undefined;
  inUse?: string | undefined;
  tools?: boolean;
  hint: string;
  onResize?: () => void;
}

export function remoteModelPicker(o: RemotePickerOptions): { nodes: Node[]; picked: () => { model: string; tools: boolean | undefined } } {
  const box = h("input", { attrs: { type: "checkbox", name: "remote-tools" } });
  box.checked = o.tools === true;
  const check = h("label", { className: "check" }, [box, h("span", { text: "This model can use Engine's tools" })]);
  const warning = h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING });
  const free = h("p", { className: "hint", attrs: { "data-note": "free" }, text: "Free models may keep what you send them." });
  const sync = (id: string): void => {
    const ourPick = o.suggested.includes(id);
    check.hidden = ourPick;
    warning.hidden = ourPick || !box.checked;
    free.hidden = o.models.find((m) => m.id === id)?.free !== true;
  };
  const list: ModelList = modelList({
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
    picked: () => ({ model: list.value(), tools: o.suggested.includes(list.value()) ? undefined : box.checked }),
  };
}
