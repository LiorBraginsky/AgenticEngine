import { MAX_MY_MODELS, type MyModel } from "@agentic/contracts";
import { entryFor, limitTools } from "./my-models.js";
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

function mergeModels(from: EngineSettings, to: EngineSettings, now: EngineSettings, talking: string | null): MyModel[] {
  const [base, draft, latest] = [from.myModels ?? [], to.myModels ?? [], now.myModels ?? []];
  const find = (list: readonly MyModel[], ref: string): MyModel | undefined => list.find((m) => m.ref === ref);
  const kept = latest.flatMap((m) => {
    const was = find(base, m.ref);
    const now = find(draft, m.ref);
    if (was !== undefined && now === undefined) return m.ref === talking && m.ref === to.models.brain ? [entryFor(to, m.ref, m.name)] : [];
    return now !== undefined && !same(was, now) ? [now] : [m];
  });
  return [...kept, ...draft.filter((m) => find(base, m.ref) === undefined && find(latest, m.ref) === undefined)];
}

export function mergeEdits(base: EngineSettings, draft: EngineSettings, latest: EngineSettings): EngineSettings {
  const out = structuredClone(mergeValue(base, draft, latest, null)) as EngineSettings;
  if (!same(base.myModels, draft.myModels)) out.myModels = mergeModels(base, draft, latest, out.models.brain).slice(0, MAX_MY_MODELS);
  limitTools(out, latest);
  return out;
}
