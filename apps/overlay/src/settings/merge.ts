import type { EngineSettings } from "./types.js";

const ATOMIC = new Set(["endpoints"]);

type Json = unknown;

function isPlainObject(x: Json): x is Record<string, Json> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function same(a: Json, b: Json): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeValue(base: Json, draft: Json, latest: Json, key: string | null): Json {
  if (key !== null && ATOMIC.has(key)) return same(draft, base) ? latest : draft;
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
