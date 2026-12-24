import type { RemoteModel } from "./remote-models.js";
import type { ProviderEntry, SettingsView } from "./types.js";

export const modelOn = (ref: string | null | undefined, server: string): string => (ref?.startsWith("openai-compat:") === true && ref.endsWith(`@${server}`) ? ref.slice(14, ref.lastIndexOf("@")) : "");

const keyProvider = (view: SettingsView | null, vendor: string): ProviderEntry | undefined => view?.catalog.providers.find((p) => p.keyProvider === vendor);

export function suggestedModels(view: SettingsView | null, vendor: string): RemoteModel[] {
  const provider = keyProvider(view, vendor);
  return (provider?.suggestedModels ?? []).map((id) => ({ id, name: provider?.modelNames?.[id] ?? id, free: false }));
}

export function modelInUse(view: SettingsView | null, used: string): string | undefined {
  const brain = view?.settings.models.brain ?? null;
  if (brain === null) return keyProvider(view, used)?.suggestedModels[0];
  return brain.startsWith("openai-compat:") ? modelOn(brain, brain.slice(brain.lastIndexOf("@") + 1)) : brain.slice(brain.indexOf(":") + 1);
}

export function nameInUse(view: SettingsView | null, used: string, seen: ReadonlyMap<string, string>): string {
  const id = modelInUse(view, used);
  if (id === undefined) return "";
  return seen.get(id) ?? keyProvider(view, used)?.modelNames?.[id] ?? id.slice(id.lastIndexOf("/") + 1);
}
