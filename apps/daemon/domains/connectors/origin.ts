import type { ConnectorOrigin } from "@agentic/contracts";
import { parseBaseUrl } from "../models/index.js";
import { PLACEHOLDER_ARG_RE, type CatalogEntry } from "./catalog.js";
import type { ConnectorRecord } from "./types.js";

type Stored<T extends ConnectorRecord["transport"]["type"]> = Extract<ConnectorRecord["transport"], { type: T }>;
type Listed<T extends CatalogEntry["transport"]["type"]> = Extract<CatalogEntry["transport"], { type: T }>;

function sameAddress(mine: Stored<"http">, listed: Listed<"http">): boolean {
  const [a, b] = [parseBaseUrl(mine.url), parseBaseUrl(listed.url)];
  return a.ok && b.ok && a.value.url === b.value.url;
}

function sameProgram(mine: Stored<"stdio">, listed: Listed<"stdio">, { auth }: CatalogEntry): boolean {
  const fixed = listed.env ?? {};
  const secrets = new Set((auth.type === "api-key" ? auth.secrets : []).flatMap((s) => (s.target.type === "env" ? [s.target.env] : [])));
  return mine.cwd === undefined
    && mine.command === listed.command
    && mine.args.length === listed.args.length
    && listed.args.every((arg, i) => PLACEHOLDER_ARG_RE.test(arg) || arg === mine.args[i])
    && Object.keys(fixed).every((name) => Object.hasOwn(mine.env, name))
    && Object.entries(mine.env).every(([name, value]) => (Object.hasOwn(fixed, name) ? fixed[name] === value : secrets.has(name)));
}

export function addedFrom({ transport: mine }: Pick<ConnectorRecord, "transport">, catalog: readonly CatalogEntry[]): CatalogEntry | undefined {
  return catalog.find((entry) => {
    const listed = entry.transport;
    if (mine.type === "http") return listed.type === "http" && sameAddress(mine, listed);
    return listed.type === "stdio" && sameProgram(mine, listed, entry);
  });
}

export function originOf(record: Pick<ConnectorRecord, "transport">, catalog: readonly CatalogEntry[]): ConnectorOrigin | undefined {
  const entry = addedFrom(record, catalog);
  if (entry === undefined) return undefined;
  const { transport: mine } = record;
  const place = mine.type === "stdio" && entry.transport.type === "stdio" ? entry.transport.args.flatMap((arg, i) => (PLACEHOLDER_ARG_RE.test(arg) ? [mine.args[i] ?? ""] : [])) : [];
  return {
    id: entry.id,
    description: entry.description,
    ...(entry.logo !== undefined ? { logo: entry.logo } : {}),
    ...(place.length > 0 ? { place: place.join(" ") } : {}),
  };
}
