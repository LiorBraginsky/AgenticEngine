import { isRetired, VOICE_LIBRARIES } from "@agentic/contracts";
import { formatSize } from "../../onboarding/language.js";
import type { ModelState, VoiceModelsView } from "../types.js";

const MB = 1_000_000;

export type Load =
  | { at: "unknown" }
  | { at: "builtin" }
  | { at: "gone" }
  | { at: "here"; ids: string[]; mb: number }
  | { at: "missing"; ids: string[]; mb: number }
  | { at: "failed"; ids: string[]; mb: number; detail: string }
  | { at: "going"; ids: string[]; have: number; total: number };

interface Part {
  id: string;
  mb: number;
  s: ModelState;
}

export interface LoadQuery {
  ids: readonly string[];
  helpers?: readonly string[];
}

const NONE: ReadonlySet<string> = new Set();

const catalogMb = (view: VoiceModelsView, id: string): number => [...view.models, ...view.helpers].find((m) => m.id === id)?.sizeMb ?? 0;

const isOnTheWay = ({ id, s }: Part, asked: ReadonlySet<string>): boolean =>
  asked.has(id) || s.state === "downloading" || (s.state === "queued" && id !== VOICE_LIBRARIES.id);

function doneMb({ s, mb }: Part): number {
  if (s.state === "installed") return mb;
  return s.state === "downloading" || s.state === "queued" ? Math.min(s.bytes / MB, mb) : 0;
}

const sum = (parts: readonly Part[], mbOf: (p: Part) => number): number => parts.reduce((total, p) => total + mbOf(p), 0);

export function loadOf(view: VoiceModelsView | null, { ids, helpers = [] }: LoadQuery, asked: ReadonlySet<string> = NONE): Load {
  if (view === null) return { at: "unknown" };
  const parts: Part[] = [];
  for (const id of new Set([...ids, ...helpers])) {
    const s = view.states[id];
    if (s === undefined) return { at: "unknown" };
    if (s.state !== "builtin") parts.push({ id, s, mb: catalogMb(view, id) });
  }
  if (parts.length === 0) return { at: "builtin" };
  const going = parts.filter((p) => isOnTheWay(p, asked));
  if (going.length > 0) {
    const models = going.filter((p) => p.id !== VOICE_LIBRARIES.id);
    return { at: "going", ids: (models.length > 0 ? models : going).map((p) => p.id), have: sum(parts, doneMb), total: sum(parts, (p) => p.mb) };
  }
  const absent = parts.filter((p) => p.s.state === "missing" || p.s.state === "failed");
  const lacking = absent.filter((p) => !isRetired(p.id));
  const need = { ids: lacking.map((p) => p.id), mb: sum(lacking, (p) => p.mb) };
  for (const { s } of lacking) if (s.state === "failed") return { at: "failed", ...need, detail: s.detail };
  if (lacking.length > 0) return { at: "missing", ...need };
  if (absent.length > 0) return { at: "gone" };
  const own = parts.filter((p) => ids.includes(p.id));
  return own.length === 0 ? { at: "builtin" } : { at: "here", ids: own.map((p) => p.id), mb: sum(own, ({ s }) => ("bytes" in s ? s.bytes / MB : 0)) };
}

export const cutShortIn = (states: VoiceModelsView["states"]): string[] => Object.entries(states).flatMap(([id, s]) => (s.state === "missing" && s.isCutShort === true && !isRetired(id) ? [id] : []));

export const isReady = (load: Load): boolean => load.at === "here" || load.at === "builtin" || load.at === "gone" || load.at === "unknown";

export const isGone = (view: VoiceModelsView, id: string): boolean => loadOf(view, { ids: [id] }).at === "gone";

export const isOffered = (view: VoiceModelsView | null, id: string): boolean => !isRetired(id) || loadOf(view, { ids: [id] }).at === "here";

export function isBusy(view: VoiceModelsView): boolean {
  return Object.values(view.states).some((s) => s.state === "queued" || s.state === "downloading") || view.fallbacks?.some((f) => f.trying) === true;
}

export function progressText(have: number, total: number): string {
  return total >= 1000 ? `${(have / 1000).toFixed(1)} of ${formatSize(total)}` : `${Math.round(have)} of ${formatSize(total)}`;
}

export function loadNote(load: Load): string {
  switch (load.at) {
    case "unknown": return "";
    case "builtin": return "Built into macOS";
    case "gone": return "No longer offered";
    case "here": return "Downloaded";
    case "going": return "Downloading";
    case "failed": return "Download failed";
    case "missing": return `Download ${formatSize(load.mb)}`;
  }
}
