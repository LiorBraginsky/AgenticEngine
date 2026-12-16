/**
 * Voice model library: which voice models are on this Mac, and fetching the missing ones.
 *
 * "Installed" is read from the Hugging Face cache, the same place the voice worker
 * (packages/voice-worker) loads weights from, so both agree without talking to each other:
 *   <cache>/models--<org>--<name>/refs/main names a snapshot; every `include` pattern matches a
 *   file in it (a whole-repo source needs a weights file); no blob is still being written
 *   (`*.incomplete` touched in the last 10 minutes: an older one is a leftover and ignored).
 * Limit: "each pattern matches a file" is weaker than "every file is there" (one shard of
 * several, or a whole repo with one weights file). A download this library ran exits 0 only
 * when complete; the gap is an interrupted or outside download, which the worker then reports.
 * The cache root follows huggingface_hub: HF_HUB_CACHE, else HF_HOME/hub, else
 * XDG_CACHE_HOME/huggingface/hub, else ~/.cache/huggingface/hub.
 *
 * Downloads go through the VoiceModelDownloader port. The default backend runs
 * huggingface_hub's snapshot_download under `uv` (the voice worker needs uv anyway) with an
 * argv array and a minimal environment: no API key or token from the daemon's env reaches it.
 * Downloads run one at a time; the rest wait in a queue.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { startProcess, type ChildProcess } from "@agentic/kernel";
import { resolveTts, VOICE_HELPERS, VOICE_MODELS, type HfSource } from "./catalog.js";
import type { EngineSettings } from "./schema.js";

/** Ids the settings use: the speech-to-text model and each language's voice. */
export function voiceModelsInUse(s: EngineSettings): string[] {
  return [s.voice.stt, ...new Set(Object.values(resolveTts(s.voice.tts)))];
}

/**
 * What a settings save asks to fetch at once (Lior 2026-12-10: a model downloads when it is
 * chosen, not when voice is first opened): the models chosen now that were not chosen before,
 * plus the helpers every conversation needs. Empty when the chosen models did not change, so an
 * unrelated save never retries a failed download. Voice on or off does not matter: onboarding
 * picks the models before the user turns voice on.
 */
export function newlyChosenModels(next: EngineSettings, prev: EngineSettings): string[] {
  const before = new Set(voiceModelsInUse(prev));
  const added = voiceModelsInUse(next).filter((id) => !before.has(id));
  return added.length > 0 ? [...added, ...VOICE_HELPERS.map((h) => h.id)] : [];
}

export type ModelState =
  | { state: "builtin" }
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number }
  | { state: "failed"; bytes: number; detail: string };

export interface VoiceModelDownloader {
  /** Fetch one source into the Hugging Face cache. Rejects with a short, value-free reason. */
  download(source: HfSource): Promise<void>;
}

/** Every id the library knows: user-selectable models plus the always-needed helpers. */
export function librarySources(): Map<string, HfSource | null> {
  const m = new Map<string, HfSource | null>();
  for (const v of VOICE_MODELS) m.set(v.id, v.source ?? null);
  for (const h of VOICE_HELPERS) m.set(h.id, h.source);
  return m;
}

export function hfCacheRoot(env: Record<string, string | undefined>, home = homedir()): string {
  if (env["HF_HUB_CACHE"]) return env["HF_HUB_CACHE"];
  if (env["HF_HOME"]) return join(env["HF_HOME"], "hub");
  if (env["XDG_CACHE_HOME"]) return join(env["XDG_CACHE_HOME"], "huggingface", "hub");
  return join(home, ".cache", "huggingface", "hub");
}

export function repoDir(cacheRoot: string, repo: string): string {
  return join(cacheRoot, `models--${repo.split("/").join("--")}`);
}

/** Snapshot-relative paths of files that resolve (a dangling link to a removed blob does not). */
function listFiles(dir: string, prefix = "", depth = 0, out: string[] = []): string[] {
  if (depth > 6) return out;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e);
    try {
      const st = statSync(p); // follows the snapshot's symlinks into blobs/
      if (st.isFile()) out.push(prefix + e);
      else if (st.isDirectory()) listFiles(p, `${prefix}${e}/`, depth + 1, out);
    } catch {
      // a dangling link: the blob is gone, so it does not count
    }
  }
  return out;
}

/** huggingface_hub's allow_patterns are fnmatch globs, where `*` also crosses `/`. */
function globToRegExp(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`);
}

const WEIGHTS = /\.(safetensors|npz|bin|onnx|gguf|pt|pth)$/;

/** Every pattern matched by some file; a whole-repo source needs at least one weights file. */
export function snapshotComplete(files: readonly string[], source: HfSource): boolean {
  if (files.length === 0) return false;
  if (!source.include) return files.some((f) => WEIGHTS.test(f));
  return source.include.every((g) => {
    const re = globToRegExp(g);
    return files.some((f) => re.test(f));
  });
}

const STALE_INCOMPLETE_MS = 10 * 60 * 1000;

/** Bytes in blobs/ (finished and partial). Used for progress, so it is approximate. */
function blobBytes(dir: string, now = Date.now()): { bytes: number; incomplete: boolean } {
  let bytes = 0;
  let incomplete = false;
  let entries: string[] = [];
  try {
    entries = readdirSync(join(dir, "blobs"));
  } catch {
    return { bytes, incomplete };
  }
  for (const e of entries) {
    try {
      const st = statSync(join(dir, "blobs", e));
      bytes += st.size;
      if (e.endsWith(".incomplete") && now - st.mtimeMs < STALE_INCOMPLETE_MS) incomplete = true;
    } catch {
      // removed while we looked
    }
  }
  return { bytes, incomplete };
}

export function isInstalled(cacheRoot: string, source: HfSource): { installed: boolean; bytes: number } {
  const dir = repoDir(cacheRoot, source.repo);
  const { bytes, incomplete } = blobBytes(dir);
  if (!existsSync(dir) || incomplete) return { installed: false, bytes };
  let ref: string;
  try {
    ref = readFileSync(join(dir, "refs", "main"), "utf8").trim();
  } catch {
    return { installed: false, bytes };
  }
  // A commit hash only: refs/main is a file on disk, not trusted as a path.
  if (!/^[0-9a-f]{7,64}$/.test(ref)) return { installed: false, bytes };
  return { installed: snapshotComplete(listFiles(join(dir, "snapshots", ref)), source), bytes };
}

export interface VoiceLibraryDeps {
  env: Record<string, string | undefined>;
  /** Absent: downloads are off (no backend on this platform); status still works. */
  downloader?: VoiceModelDownloader;
  log?: (line: string) => void;
}

export class VoiceModelLibrary {
  private readonly sources = librarySources();
  private readonly queue: string[] = [];
  private active: string | null = null;
  private readonly failures = new Map<string, string>();
  private idle: Promise<void> = Promise.resolve();

  constructor(private readonly deps: VoiceLibraryDeps) {}

  get canDownload(): boolean {
    return this.deps.downloader !== undefined;
  }

  knows(id: string): boolean {
    return this.sources.has(id);
  }

  state(id: string): ModelState {
    const source = this.sources.get(id);
    if (source === undefined) throw new Error(`unknown voice model ${id}`);
    if (source === null) return { state: "builtin" };
    const disk = isInstalled(hfCacheRoot(this.deps.env), source);
    if (this.active === id) return { state: "downloading", bytes: disk.bytes };
    if (this.queue.includes(id)) return { state: "queued", bytes: disk.bytes };
    if (disk.installed) return { state: "installed", bytes: disk.bytes };
    const failed = this.failures.get(id);
    if (failed !== undefined) return { state: "failed", bytes: disk.bytes, detail: failed };
    return { state: "missing", bytes: disk.bytes };
  }

  states(): Record<string, ModelState> {
    return Object.fromEntries([...this.sources.keys()].map((id) => [id, this.state(id)]));
  }

  /**
   * Queue a download. Returns false for an unknown id or when downloads are off. A model
   * that is built in, installed, queued or downloading is left as is (true: nothing to do).
   */
  request(id: string): boolean {
    if (!this.deps.downloader || !this.sources.has(id)) return false;
    const s = this.state(id).state;
    if (s === "builtin" || s === "installed" || s === "queued" || s === "downloading") return true;
    this.failures.delete(id);
    this.queue.push(id);
    if (this.active === null) this.idle = this.drain();
    return true;
  }

  /**
   * Delete one downloaded voice model from the Hugging Face cache (the folder of its catalogue
   * repo, nothing else). Refused for a model the settings use, a helper every conversation needs,
   * a built-in voice, and one that is downloading or queued.
   */
  remove(id: string, inUse: readonly string[]): { ok: true } | { ok: false; error: "unknown_model" | "in_use" | "busy" | "not_removable" } {
    const source = this.sources.get(id);
    if (source === undefined) return { ok: false, error: "unknown_model" };
    if (source === null || VOICE_HELPERS.some((h) => h.id === id)) return { ok: false, error: "not_removable" };
    if (inUse.includes(id)) return { ok: false, error: "in_use" };
    if (this.active === id || this.queue.includes(id)) return { ok: false, error: "busy" };
    // The path comes from the catalogue's repo id only, never from the request.
    rmSync(repoDir(hfCacheRoot(this.deps.env), source.repo), { recursive: true, force: true });
    this.failures.delete(id);
    this.deps.log?.(`[voice-models] ${id} removed`);
    return { ok: true };
  }

  /** Resolves when the queue is empty (tests). */
  settled(): Promise<void> {
    return this.idle;
  }

  private async drain(): Promise<void> {
    const downloader = this.deps.downloader;
    if (!downloader) return;
    for (let id = this.queue.shift(); id !== undefined; id = this.queue.shift()) {
      const source = this.sources.get(id);
      if (!source) continue;
      this.active = id;
      this.deps.log?.(`[voice-models] downloading ${id}`);
      try {
        await downloader.download(source);
        // A clean exit is not proof: check the files the worker will load are really there.
        if (!isInstalled(hfCacheRoot(this.deps.env), source).installed) {
          throw new Error("download finished but some model files are missing");
        }
        this.deps.log?.(`[voice-models] ${id} downloaded`);
      } catch (e) {
        const detail = e instanceof Error ? e.message : "download failed";
        this.failures.set(id, detail);
        this.deps.log?.(`[voice-models] ${id} failed: ${detail}`);
      } finally {
        this.active = null;
      }
    }
  }
}

/** Environment names the download subprocess may see. Nothing else (no API keys, no tokens). */
const PASS_ENV = /^(PATH|HOME|USER|LANG|LC_[A-Z]+|TMPDIR|HF_HOME|HF_HUB_CACHE|XDG_CACHE_HOME|UV_[A-Z_]+|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/;

export function downloadEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = { HF_HUB_DISABLE_TELEMETRY: "1" };
  for (const [k, v] of Object.entries(env)) if (v !== undefined && PASS_ENV.test(k)) out[k] = v;
  return out;
}

/** Pinned so a fresh machine gets the version this was written against, not whatever is newest. */
export const HF_HUB_REQUIREMENT = "huggingface_hub==2.6.0";

/**
 * Python run under uv; the repo and patterns arrive as argv, never inside the code.
 * `-I` (isolated): no PYTHON* env, no user site, and the working folder is not on the import
 * path, so a planted `huggingface_hub.py` next to the daemon is never imported.
 */
const SNAPSHOT_PY = "import sys\nfrom huggingface_hub import snapshot_download\nsnapshot_download(sys.argv[1], allow_patterns=sys.argv[2:] or None)\n";

export function downloadArgv(source: HfSource, uv = "uv"): string[] {
  // --no-config: no uv.toml/pyproject.toml from the cwd or its parents can redirect the index.
  return [uv, "run", "--no-project", "--no-config", "--quiet", "--with", HF_HUB_REQUIREMENT, "python", "-I", "-c", SNAPSHOT_PY, source.repo, ...(source.include ?? [])];
}

const DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000;

/** The default backend: huggingface_hub under uv. */
export function uvDownloader(env: Record<string, string | undefined>, uv = "uv"): VoiceModelDownloader {
  return {
    async download(source) {
      let proc: ChildProcess<"ignore", "ignore", "ignore">;
      try {
        proc = startProcess(downloadArgv(source, uv), { cwd: tmpdir(), env: downloadEnv(env), stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      } catch {
        throw new Error("uv is not installed (brew install uv)");
      }
      const timer = setTimeout(() => proc.kill(), DOWNLOAD_TIMEOUT_MS);
      try {
        const code = await proc.exited;
        if (code !== 0) throw new Error(`download failed (exit ${code}); check the network and disk space`);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
