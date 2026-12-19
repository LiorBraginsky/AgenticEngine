/** Quick setup: the named server a choice is reached through, and putting it into the settings. */
import type { EngineSettings, ProviderEntry, SettingsView } from "./types.js";

type Server = NonNullable<ProviderEntry["endpoint"]>;
export const SERVER_TAKEN = "Your settings already have a server with this name and another address. Rename it in Advanced, then try again.";

/** The named server a choice is reached through, if any. */
export function serverOf(choice: string, view: SettingsView): Server | undefined {
  return view.catalog.providers.find((p) => p.keyProvider === choice)?.endpoint;
}

/** Put the server into the settings. False: the name is taken by another address (nothing is overwritten). */
export function addServer(next: EngineSettings, server: (Server & { tools?: boolean }) | undefined): boolean {
  if (server === undefined) return true;
  const has = next.endpoints[server.name];
  if (has !== undefined) return has.baseUrl === server.baseUrl;
  next.endpoints[server.name] = { baseUrl: server.baseUrl, profile: server.profile as EngineSettings["endpoints"][string]["profile"], ...(server.tools === true ? { tools: true } : {}) };
  return true;
}
