import type { EngineSettings, ProviderEntry, SettingsView } from "./types.js";

type Server = NonNullable<ProviderEntry["endpoint"]>;
export const SERVER_TAKEN = "Your settings already have a server with this name and another address. Rename it in Models → Cloud services, then try again.";

export function serverOf(choice: string, view: SettingsView): Server | undefined {
  return view.catalog.providers.find((p) => p.keyProvider === choice)?.endpoint;
}

const SERVER_KEY = "compat:";

export function addressOf(choice: string, view: SettingsView): string | undefined {
  if (!choice.startsWith(SERVER_KEY)) return undefined;
  return serverOf(choice, view)?.baseUrl ?? view.settings.endpoints[choice.slice(SERVER_KEY.length)]?.baseUrl;
}

export function listOf(choice: string, view: SettingsView): { endpoint: string } | { provider: string } | undefined {
  const server = serverOf(choice, view);
  if (server !== undefined) return { endpoint: server.name };
  const provider = view.catalog.providers.find((p) => p.keyProvider === choice);
  return provider !== undefined && choice.startsWith("model:") ? { provider: provider.vendor } : undefined;
}

export function checkOf(choice: string, view: SettingsView): ReturnType<typeof listOf> {
  const provider = view.catalog.providers.find((p) => p.keyProvider === choice);
  return listOf(choice, view) ?? (provider?.account !== undefined ? { provider: provider.vendor } : undefined);
}

export function addServer(next: EngineSettings, server: (Server & { tools?: boolean }) | undefined): boolean {
  if (server === undefined) return true;
  const has = next.endpoints[server.name];
  if (has !== undefined) return has.baseUrl === server.baseUrl;
  next.endpoints[server.name] = { baseUrl: server.baseUrl, profile: server.profile as EngineSettings["endpoints"][string]["profile"], ...(server.tools === true ? { tools: true } : {}) };
  return true;
}
