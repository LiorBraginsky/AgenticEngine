import { ENGINE_CONNECTOR_ID } from "@agentic/contracts";

const ID_MAX = 24;
export const QUALIFIED_NAME_MAX = 64;

export { ENGINE_CONNECTOR_ID } from "@agentic/contracts";
export const RESERVED_CONNECTOR_IDS: ReadonlySet<string> = new Set([ENGINE_CONNECTOR_ID]);

export function deriveConnectorId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, ID_MAX)
      .replace(/-+$/g, "") || "connector";
  const free = (id: string) => !taken.has(id) && !RESERVED_CONNECTOR_IDS.has(id);
  if (free(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, ID_MAX - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (free(candidate)) return candidate;
  }
}

export function qualifyToolName(connectorId: string, toolName: string, taken: Set<string>): string {
  const raw = `${connectorId}__${toolName}`.replace(/[^A-Za-z0-9_-]/g, "_");
  let name = raw.slice(0, QUALIFIED_NAME_MAX);
  for (let n = 2; taken.has(name); n++) {
    const suffix = `_${n}`;
    name = `${raw.slice(0, QUALIFIED_NAME_MAX - suffix.length)}${suffix}`;
  }
  taken.add(name);
  return name;
}
