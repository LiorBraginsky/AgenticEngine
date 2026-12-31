export interface MacUse {
  bytes: number;
  unfinished: boolean;
  downloading: boolean;
  kept: boolean;
}

export const NOTHING_HERE: MacUse = { bytes: 0, unfinished: false, downloading: false, kept: false };

export const sizeOf = (bytes: number): string => (bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

export function macLine({ bytes, unfinished, downloading, kept }: MacUse, listed: boolean): string {
  if (downloading) return "Downloading a model";
  if (unfinished) return `An unfinished download takes ${sizeOf(bytes)}`;
  if (bytes > 0) return `Downloaded models take ${sizeOf(bytes)}`;
  if (kept) return "A download did not finish";
  return listed ? "Free and private. No key needed" : "Free and private. Nothing downloaded by Engine";
}

export const macManages = ({ kept }: MacUse, listed: boolean): boolean => listed || kept;
