import type { EngineSettings } from "./types.js";

type Json = unknown;

function isPlainObject(x: Json): x is Record<string, Json> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function same(a: Json, b: Json): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeServers(base: Record<string, Json>, draft: Record<string, Json>, latest: Record<string, Json>): Record<string, Json> {
  const names = [...new Set([...Object.keys(latest), ...Object.keys(draft)])];
  const kept = names.map((n): [string, Json] => [n, same(draft[n], base[n]) ? latest[n] : draft[n]]);
  return Object.fromEntries(kept.filter(([, server]) => server !== undefined));
}

function mergeValue(base: Json, draft: Json, latest: Json, key: string | null): Json {
  if (key === "endpoints" && isPlainObject(base) && isPlainObject(draft) && isPlainObject(latest)) return mergeServers(base, draft, latest);
  if (isPlainObject(base) && isPlainObject(draft) && isPlainObject(latest)) {
    const out: Record<string, Json> = {};
    for (const k of new Set([...Object.keys(latest), ...Object.keys(draft)])) {
      out[k] = mergeValue(base[k], draft[k], latest[k], k);
    }
    return out;
  }
  return same(draft, base) ? latest : draft;
}

export function mergeEdits(base: EngineSettings, draft: EngineSettings, latest: EngineSettings): EngineSettings {
  return mergeValue(base, draft, latest, null) as EngineSettings;
}
