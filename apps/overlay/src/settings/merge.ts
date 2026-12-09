/**
 * Three-way merge for Save: other writers (the panel's presence shortcut, another window)
 * may change settings while this screen holds a draft. Save sends the user's edits on top
 * of the latest server copy, so a change made elsewhere is not undone.
 *
 * Rule per leaf: if the draft differs from the base (the copy the draft started from), the
 * user edited it → take the draft; otherwise take the latest server value. Records whose
 * keys the user adds or removes (endpoints) are one leaf.
 */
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
