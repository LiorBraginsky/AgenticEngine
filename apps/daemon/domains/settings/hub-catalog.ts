/**
 * The model catalogue beyond Engine's own list: GGUF repositories on Hugging Face, behind the
 * owner's safety filters (GGUF files only, no repository that runs its own code, known
 * publishers only). Nothing here is marked recommended: rows are neutral facts.
 * A pick resolves to ONE file with the size and SHA-256 the Hub publishes for it, so the
 * download is pinned like Engine's own models (engine-models.ts).
 */
import { readCapped } from "@agentic/kernel";
import publishersFile from "./hub-publishers.json" with { type: "json" };
import { MODEL_FILE_SUFFIX } from "../models/index.js";
import type { EngineModel } from "./catalog.js";

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const HUB = "https://huggingface.co";
export const HUB_PUBLISHERS: readonly string[] = publishersFile.publishers;
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
/** A file name the models folder can hold as is: no folders, no odd characters. */
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.gguf$/;
const SPLIT = /-\d{5}-of-\d{5}\.gguf$/;
const SHA = /^[0-9a-f]{64}$/;
/** Bigger files do not fit a Mac that runs Engine comfortably. */
export const HUB_MAX_BYTES = 24e9;
/** A Hub answer bigger than this is not read (a list of 100 repositories is far smaller). */
export const HUB_MAX_REPLY_BYTES = 4 * 1024 * 1024;
const HUB_TIMEOUT_MS = 10_000;

/** GET a Hub API path; the parsed JSON, or null when it can't be had within the limits. */
async function hubJson(fetchFn: FetchFn, path: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(HUB_TIMEOUT_MS);
  try {
    const res = await fetchFn(`${HUB}${path}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error" });
    if (!res.ok) return null;
    const text = await readCapped(res, HUB_MAX_REPLY_BYTES);
    return text === null ? null : (JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

/** Preferred quantizations, best first: a good size/quality balance for a Mac. */
const QUANTS = ["Q4_K_M", "Q4_0", "Q4_K_S", "Q5_K_M", "Q8_0"];

export interface HubResult {
  repo: string;
  publisher: string;
  downloads: number;
  likes: number;
  licence: string;
}

export const isHubRepo = (repo: string): boolean => REPO.test(repo) && HUB_PUBLISHERS.includes(repo.slice(0, repo.indexOf("/")));

interface ListedModel {
  id?: unknown;
  downloads?: unknown;
  likes?: unknown;
  tags?: unknown;
}

const tagsOf = (m: ListedModel): string[] => (Array.isArray(m.tags) ? m.tags.filter((t): t is string => typeof t === "string") : []);
const licenceOf = (tags: string[]): string => tags.find((t) => t.startsWith("license:"))?.slice("license:".length) ?? "";

/** One page of GGUF repositories matching the words, most downloaded first, filtered. */
export async function searchHub(fetchFn: FetchFn, query: string, signal?: AbortSignal): Promise<HubResult[] | null> {
  const q = new URLSearchParams({ filter: "gguf", sort: "downloads", direction: "-1", limit: "100" });
  const words = query.trim().slice(0, 80);
  if (words !== "") q.set("search", words);
  const body = await hubJson(fetchFn, `/api/models?${q}`, signal);
  if (!Array.isArray(body)) return null;
  const out: HubResult[] = [];
  for (const m of body as ListedModel[]) {
    if (typeof m.id !== "string" || !isHubRepo(m.id)) continue;
    const tags = tagsOf(m);
    if (!tags.includes("gguf") || tags.includes("custom_code")) continue;
    out.push({
      repo: m.id,
      publisher: m.id.slice(0, m.id.indexOf("/")),
      downloads: typeof m.downloads === "number" ? m.downloads : 0,
      likes: typeof m.likes === "number" ? m.likes : 0,
      licence: licenceOf(tags),
    });
  }
  return out;
}

interface TreeEntry {
  type?: unknown;
  path?: unknown;
  lfs?: { oid?: unknown; size?: unknown };
}

/** The one file Engine downloads from a repository, or why there is none. */
export async function pickHubFile(fetchFn: FetchFn, repo: string, licence: string): Promise<{ ok: true; model: EngineModel } | { ok: false; reason: "not_allowed" | "unreachable" | "no_file" }> {
  if (!isHubRepo(repo)) return { ok: false, reason: "not_allowed" };
  const body = await hubJson(fetchFn, `/api/models/${repo}/tree/main`);
  if (!Array.isArray(body)) return { ok: false, reason: "unreachable" };
  const files = (body as TreeEntry[]).flatMap((e) => {
    const path = e.path, sha = e.lfs?.oid, size = e.lfs?.size;
    if (e.type !== "file" || typeof path !== "string" || !FILE.test(path) || SPLIT.test(path)) return [];
    if (typeof sha !== "string" || !SHA.test(sha) || typeof size !== "number" || size <= 0 || size > HUB_MAX_BYTES) return [];
    // A vision projector is not a model on its own.
    if (/^mmproj/i.test(path)) return [];
    return [{ path, sha, size }];
  });
  const rank = (p: string): number => {
    const i = QUANTS.findIndex((q) => p.toUpperCase().includes(q.toUpperCase()));
    return i < 0 ? QUANTS.length : i;
  };
  const best = files.sort((a, b) => rank(a.path) - rank(b.path) || a.size - b.size)[0];
  if (best === undefined) return { ok: false, reason: "no_file" };
  const stem = best.path.slice(0, -MODEL_FILE_SUFFIX.length);
  return {
    ok: true,
    model: {
      id: `hub:${repo}`,
      name: stem,
      file: best.path,
      url: `${HUB}/${repo}/resolve/main/${encodeURIComponent(best.path)}`,
      bytes: best.size,
      sha256: best.sha,
      licence,
      licenceUrl: `${HUB}/${repo}`,
      recommended: false,
      note: `From ${repo} on Hugging Face.`,
    },
  };
}
