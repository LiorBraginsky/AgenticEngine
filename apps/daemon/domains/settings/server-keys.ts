import { parseBaseUrl } from "../models/index.js";
import { PROVIDERS } from "./catalog.js";
import type { EngineSettings } from "./schema.js";

export type ServerKeys = NonNullable<EngineSettings["serverKeys"]>;

function remoteOrigin(baseUrl: string): string | undefined {
  const parsed = parseBaseUrl(baseUrl);
  return parsed.ok && !parsed.value.loopback ? new URL(parsed.value.url).origin : undefined;
}

export const isSameServer = (a: string, b: string): boolean => remoteOrigin(a) !== undefined && remoteOrigin(a) === remoteOrigin(b);

export const hasRemoteServer = (s: EngineSettings): boolean => Object.values(s.endpoints).some((e) => remoteOrigin(e.baseUrl) !== undefined);

export function serversWithOldKeys(s: EngineSettings): ServerKeys {
  const out: ServerKeys = {};
  for (const [name, { baseUrl }] of Object.entries(s.endpoints)) {
    const origin = remoteOrigin(baseUrl);
    const service = PROVIDERS.find((p) => p.endpoint?.name === name)?.endpoint;
    if (origin === undefined || (service !== undefined && !isSameServer(service.baseUrl, baseUrl))) continue;
    out[name] = origin;
  }
  return out;
}

export function boundTo({ serverKeys = {} }: EngineSettings, name: string): string | undefined {
  return Object.hasOwn(serverKeys, name) ? serverKeys[name] : undefined;
}
