import type { KeyResult } from "./api.js";
import { h } from "./dom.js";
import type { RemoteModel } from "./remote-models.js";
import type { ProviderEntry, SettingsView } from "./types.js";

export const failure = (text: string | undefined): Node | null => (text !== undefined ? h("p", { className: "error", attrs: { "data-note": "failed", role: "alert" }, text }) : null);

export function notStored(r: Exclude<KeyResult, { kind: "ok" }>): string {
  if (r.kind === "not-stored") return r.detail;
  return r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?";
}

const keyProvider = (view: SettingsView | null, vendor: string): ProviderEntry | undefined => view?.catalog.providers.find((p) => p.keyProvider === vendor);

export function suggestedModels(view: SettingsView | null, vendor: string): RemoteModel[] {
  const provider = keyProvider(view, vendor);
  return (provider?.suggestedModels ?? []).map((id) => ({ id, name: provider?.modelNames?.[id] ?? id, free: false }));
}

export function modelInUse(view: SettingsView | null, used: string): string | undefined {
  const brain = view?.settings.models.brain ?? null;
  if (brain === null) return keyProvider(view, used)?.suggestedModels[0];
  return brain.slice(brain.indexOf(":") + 1).replace(/@[^@]*$/, "");
}

export function nameInUse(view: SettingsView | null, used: string | null, seen: ReadonlyMap<string, string>): string {
  const id = used === null ? undefined : modelInUse(view, used);
  if (used === null || id === undefined) return "";
  return seen.get(id) ?? keyProvider(view, used)?.modelNames?.[id] ?? id.slice(id.lastIndexOf("/") + 1);
}
