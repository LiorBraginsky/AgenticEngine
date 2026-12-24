import type { ToolSet } from "ai";
import type { ModelErrorKind, ModelSource } from "../types.js";

export interface SearchStep {
  usage: unknown;
  metadata: unknown;
  toolResults: unknown[];
}

export interface SearchReport {
  searches: number | null;
  usd: number | null;
  sources?: ReadonlyArray<{ url: string; title?: string | undefined }>;
}

export interface VendorSearch {
  tools?: ToolSet;
  required?: true;
  providerOptions?: Record<string, Record<string, unknown>>;
  report(step: SearchStep): SearchReport;
  pausedReason?: string;
  failureKind?(error: unknown): ModelErrorKind;
}

const MAX_SOURCES = 50;
const MAX_URL_CHARS = 2048;
const MAX_TITLE_CHARS = 300;

export class SourceList {
  private readonly seen = new Set<string>();

  get empty(): boolean {
    return this.seen.size === 0;
  }

  add(url: string, title?: string): ModelSource | undefined {
    if (this.seen.size >= MAX_SOURCES || url.length > MAX_URL_CHARS || this.seen.has(url)) return undefined;
    const protocol = URL.parse(url)?.protocol;
    if (protocol !== "http:" && protocol !== "https:") return undefined;
    this.seen.add(url);
    const shown = title?.trim().slice(0, MAX_TITLE_CHARS);
    return { url, ...(shown ? { title: shown } : {}) };
  }
}

export function flatPrice(searches: number | null, usdPerSearch: number): number | null {
  return searches === null ? null : searches * usdPerSearch;
}
