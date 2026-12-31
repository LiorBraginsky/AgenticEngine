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
const BARE_NUMBER = /^\d+$/;

export class SourceList {
  private readonly seen = new Set<string>();

  get empty(): boolean {
    return this.seen.size === 0;
  }

  add(url: string, title?: string): ModelSource | undefined {
    const parsed = URL.parse(url);
    if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "") return undefined;
    if (this.seen.size >= MAX_SOURCES || parsed.href.length > MAX_URL_CHARS || this.seen.has(parsed.href)) return undefined;
    this.seen.add(parsed.href);
    const shown = title?.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);
    return { url: parsed.href, ...(shown && title !== url && !BARE_NUMBER.test(shown) ? { title: shown } : {}) };
  }
}

export function flatPrice(searches: number | null, usdPerSearch: number): number | null {
  return searches === null ? null : searches * usdPerSearch;
}
