/**
 * Connector ids and qualified tool names (Phase 3a spec, Terms).
 */

const ID_MAX = 24;
export const QUALIFIED_NAME_MAX = 64;

/** `My GitHub (work)` → `my-github-work`, unique among `taken`, ≤ 24 chars, `[a-z0-9-]`. */
export function deriveConnectorId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, ID_MAX)
      .replace(/-+$/g, "") || "connector";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, ID_MAX - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * `<connectorId>__<toolName>`, characters outside `[A-Za-z0-9_-]` replaced by `_`, cut to 64.
 * Collisions (after cutting/sanitizing) get a numeric suffix; `taken` is updated.
 */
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
