import type { EngineModelsView, VoiceModelsView } from "./types.js";

export interface MacUse {
  bytes: number;
  unfinished: boolean;
  downloading: boolean;
  kept: boolean;
}

export const NOTHING_HERE: MacUse = { bytes: 0, unfinished: false, downloading: false, kept: false };

export const sizeOf = (bytes: number): string => (bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

type Downloads = Pick<EngineModelsView, "usedBytes"> & { states: Readonly<Record<string, { state: string; bytes?: number }>> };

function useOf({ states, usedBytes }: Downloads): MacUse {
  const all = Object.values(states).filter((s) => s.state !== "missing" && s.state !== "builtin");
  const installed = all.reduce((sum, s) => sum + (s.state === "installed" ? (s.bytes ?? 0) : 0), 0);
  const bytes = usedBytes ?? installed;
  return { bytes, unfinished: all.length === 0 && bytes > 0, downloading: all.some((s) => s.state === "queued" || s.state === "downloading"), kept: all.length > 0 || bytes > 0 };
}

export function macUse(thinking: EngineModelsView | undefined, voice: VoiceModelsView | null): MacUse {
  const parts = [thinking, voice].flatMap((v) => (v === undefined || v === null ? [] : [useOf(v)]));
  const kept = parts.filter((p) => p.kept);
  return {
    bytes: parts.reduce((sum, p) => sum + p.bytes, 0),
    unfinished: kept.length > 0 && kept.every((p) => p.unfinished),
    downloading: parts.some((p) => p.downloading),
    kept: kept.length > 0,
  };
}

export function macLine({ bytes, unfinished, downloading, kept }: MacUse, listed: boolean): string {
  if (downloading) return "Downloading a model";
  if (unfinished) return `An unfinished download takes ${sizeOf(bytes)}`;
  if (bytes > 0) return `Downloaded models take ${sizeOf(bytes)}`;
  if (kept) return "A download did not finish";
  return listed ? "Free and private. No key needed" : "Free and private. Nothing downloaded by Engine";
}
