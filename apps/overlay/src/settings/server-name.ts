import type { EngineSettings, ProviderEntry } from "./types.js";

export const asServerName = (typed: string): string => typed.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function serviceWithName(name: string, providers: readonly ProviderEntry[]): string | undefined {
  const service = providers.find((p) => p.endpoint?.name === name);
  return service === undefined ? undefined : (service.name ?? service.label);
}

export function serverNameProblem(name: string, endpoints: EngineSettings["endpoints"], providers: readonly ProviderEntry[]): string | undefined {
  if (name === "") return "Write a name with English letters or digits.";
  const service = serviceWithName(name, providers);
  if (service !== undefined) return `Engine keeps the key of ${service} under the name ${name}. Write another name.`;
  return Object.hasOwn(endpoints, name) ? `You already have a server named ${name}. Write another name.` : undefined;
}
