/**
 * A remote server of the catalogue (OpenRouter today) after its key is saved: pick one of the
 * models it offers that can call tools. The Engine asks the server (GET /settings/remote-models);
 * the list is public, no key goes with it. Our suggested models already run with Engine's tools;
 * any other one gets them only when the person turns the switch on, after the same warning as
 * "Other…" (owner, 2026-12-19). DOM via createElement + textContent only.
 */
import { clientOf, timeoutOf, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h } from "./dom.js";

export interface RemoteModel {
  id: string;
  name: string;
  free: boolean;
}

const ID = /^[A-Za-z0-9._/:-]{1,200}$/;

/** The server's tool-calling models, or null when the Engine could not get them. */
export async function fetchRemoteModels(api: SettingsApiDeps, endpoint: string): Promise<RemoteModel[] | null> {
  const sent = await clientOf(api).send("settings.remote-models", { query: { endpoint } }, { timeoutMs: Math.max(15_000, timeoutOf(api).timeoutMs ?? 0), read: (res): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) });
  if (sent.kind !== "response" || !sent.ok) return null;
  const body = sent.value as { reachable?: unknown; models?: unknown } | undefined;
  if (body?.reachable !== true || !Array.isArray(body.models)) return null;
  return body.models.flatMap((m: unknown) => {
    const o = m as Partial<RemoteModel> | null;
    return o !== null && typeof o === "object" && typeof o.id === "string" && ID.test(o.id) ? [{ id: o.id, name: typeof o.name === "string" ? o.name : o.id, free: o.free === true }] : [];
  });
}

/** Suggested first (as the catalogue orders them), then every other one by name. */
export function remoteModelPicker(models: readonly RemoteModel[], suggested: readonly string[], use: (model: string, tools: boolean | undefined) => void, row: (submit: () => void) => Node): Node[] {
  const select = h("select", { attrs: { name: "remote-model" } });
  const ours = suggested.flatMap((id) => models.filter((m) => m.id === id));
  const rest = models.filter((m) => !suggested.includes(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  const group = (label: string, list: readonly RemoteModel[]): void => {
    if (list.length === 0) return;
    const g = select.appendChild(h("optgroup", { attrs: { label } }));
    for (const m of list) {
      const o = h("option", { text: m.free ? `${m.name} (free)` : m.name });
      o.value = m.id;
      g.appendChild(o);
    }
  };
  group("Suggested", ours);
  group("All with tools", rest);
  const box = h("input", { attrs: { type: "checkbox", name: "remote-tools" } });
  const check = h("label", { className: "check" }, [box, h("span", { text: "This model can use Engine's tools" })]);
  const warning = h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING });
  const free = h("p", { className: "hint", attrs: { "data-note": "free" }, text: "Free models may keep what you send them." });
  const sync = (): void => {
    const ourPick = suggested.includes(select.value);
    check.hidden = ourPick;
    warning.hidden = ourPick || !box.checked;
    free.hidden = models.find((m) => m.id === select.value)?.free !== true;
  };
  select.addEventListener("change", sync);
  box.addEventListener("change", sync);
  sync();
  return [
    h("p", { className: "hint", text: "Pick a model. The list shows only models that can call tools." }),
    select,
    check,
    warning,
    free,
    row(() => use(select.value, suggested.includes(select.value) ? undefined : box.checked)),
  ];
}
