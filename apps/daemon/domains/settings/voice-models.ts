import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { addedLanguages, isKeptLocal, type ModelState } from "@agentic/contracts";
import { background, homeDir, startProcessGroup, tempDir, type ProcessGroup } from "@agentic/kernel";
import { isRetired, VOICE_HELPERS, VOICE_LIBRARIES, VOICE_MODELS, VOICE_PRINTS, usesCloud, voicePlan, type HfSource, type VoiceHelper } from "./catalog.js";
import type { EngineSettings } from "./schema.js";

export function voiceModelsInUse(s: EngineSettings): string[] {
  const plan = voicePlan(s.voice);
  const ears = usesCloud(s.voice, "hear") ? [] : [plan.stt, ...Object.values(plan.listen)];
  const mouths = usesCloud(s.voice, "speak") ? addedLanguages(s.voice).filter((l) => isKeptLocal(s.voice, l)).map((l) => plan.tts[l]) : Object.values(plan.tts);
  return [...new Set([...ears, ...mouths])];
}

export function newlyChosenModels(next: EngineSettings, prev: EngineSettings): string[] {
  const modeOnly = next.voice.mode !== prev.voice.mode;
  const before = new Set([...voiceModelsInUse(prev), ...(modeOnly ? voiceModelsInUse({ ...prev, voice: { ...prev.voice, mode: next.voice.mode } }) : [])]);
  const added = voiceModelsInUse(next).filter((id) => !before.has(id));
  return added.length > 0 ? [...added, ...VOICE_HELPERS.map((h) => h.id)] : [];
}

export function noLongerChosenModels(next: EngineSettings, prev: EngineSettings): string[] {
  const choices = ({ voice }: EngineSettings): string => JSON.stringify({ ...voice, mode: undefined });
  if (choices(next) === choices(prev)) return [];
  const inNextMode = { ...prev, voice: { ...prev.voice, mode: next.voice.mode } };
  const now = new Set(voiceModelsInUse(next));
  return [...new Set([...voiceModelsInUse(prev), ...voiceModelsInUse(inNextMode)])].filter((id) => !now.has(id));
}

export function voiceModelsNeeded(s: EngineSettings): string[] {
  return [...voiceModelsInUse(s), ...VOICE_HELPERS.map((h) => h.id)];
}

export interface VoiceModelDownloader {
  download(source: HfSource, signal?: AbortSignal): Promise<void>;
}

export interface VoiceLibraries {
  ready(voices: readonly string[]): Promise<boolean>;
  prepare(voices: readonly string[], signal?: AbortSignal): Promise<void>;
}

const LIBRARIES_BYTES = VOICE_LIBRARIES.sizeMb * 1_000_000;
export const RECHECK_LIBRARIES_MS = 10_000;

export function librarySources(): Map<string, HfSource | null> {
  const m = new Map<string, HfSource | null>();
  for (const v of VOICE_MODELS) m.set(v.id, v.source ?? null);
  for (const h of [...VOICE_HELPERS, VOICE_PRINTS]) m.set(h.id, h.source);
  return m;
}

export function hfCacheRoot(env: Record<string, string | undefined>, home = homeDir()): string {
  if (env["HF_HUB_CACHE"]) return env["HF_HUB_CACHE"];
  if (env["HF_HOME"]) return join(env["HF_HOME"], "hub");
  if (env["XDG_CACHE_HOME"]) return join(env["XDG_CACHE_HOME"], "huggingface", "hub");
  return join(home, ".cache", "huggingface", "hub");
}

export function repoDir(cacheRoot: string, repo: string): string {
  return join(cacheRoot, `models--${repo.split("/").join("--")}`);
}

const HUB_STORE = "blobs";
const SHARED_BLOB = /^[0-9a-f]{64}$/;

function sharedBlobOf(cacheRoot: string, link: string): string | undefined {
  try {
    if (!lstatSync(link).isSymbolicLink()) return undefined;
    const target = resolve(link, "..", readlinkSync(link));
    const name = basename(target);
    return SHARED_BLOB.test(name) && target === resolve(cacheRoot, HUB_STORE, name.slice(0, 2), name) ? target : undefined;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

function linksInCache(cacheRoot: string): string[] {
  return readdirSync(cacheRoot, { withFileTypes: true }).flatMap((repo) => {
    const blobs = join(cacheRoot, repo.name, "blobs");
    if (!repo.isDirectory() || repo.name === HUB_STORE || lstatSync(blobs, { throwIfNoEntry: false }) === undefined) return [];
    return readdirSync(blobs).map((f) => join(blobs, f));
  });
}

function dropUnusedBlob(cacheRoot: string, blob: string): void {
  try {
    const listed = readFileSync(`${blob}.refs`, "utf8").split(/\r?\n/).filter((l) => l !== "").map((l) => join(cacheRoot, l));
    if ([...listed, ...linksInCache(cacheRoot)].some((link) => sharedBlobOf(cacheRoot, link) === blob)) return;
    rmSync(blob, { force: true });
    rmSync(`${blob}.refs`, { force: true });
  } catch {
    return;
  }
}

function hasHubStore(cacheRoot: string): boolean {
  try {
    const store = join(cacheRoot, HUB_STORE);
    return lstatSync(store).isDirectory() && readFileSync(join(store, ".huggingface-shared-blobs"), "utf8") === "1\n";
  } catch {
    return false;
  }
}

function removeRepo(cacheRoot: string, repo: string): void {
  const dir = repoDir(cacheRoot, repo);
  const blobs = join(dir, "blobs");
  const shared = hasHubStore(cacheRoot) && existsSync(blobs)
    ? readdirSync(blobs).flatMap((f) => sharedBlobOf(cacheRoot, join(blobs, f)) ?? [])
    : [];
  rmSync(dir, { recursive: true, force: true });
  for (const blob of new Set(shared)) dropUnusedBlob(cacheRoot, blob);
}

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
      const st = statSync(p);
      if (st.isFile()) out.push(prefix + e);
      else if (st.isDirectory()) listFiles(p, `${prefix}${e}/`, depth + 1, out);
    } catch {
    }
  }
  return out;
}

function globToRegExp(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`);
}

const WEIGHTS = /\.(safetensors|npz|bin|onnx|gguf|pt|pth)$/;

export function snapshotComplete(files: readonly string[], source: HfSource): boolean {
  if (files.length === 0) return false;
  const needed = source.required ?? source.include;
  if (!needed) return files.some((f) => WEIGHTS.test(f));
  return needed.every((g) => {
    const re = globToRegExp(g);
    return files.some((f) => re.test(f));
  });
}

const UNFINISHED = ".engine-unfinished";

function dropPartFiles(dir: string): void {
  const blobs = join(dir, "blobs");
  if (!existsSync(blobs)) return;
  for (const f of readdirSync(blobs)) if (f.endsWith(".incomplete")) rmSync(join(blobs, f), { force: true });
}

const STALE_INCOMPLETE_MS = 10 * 60 * 1000;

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
    }
  }
  return { bytes, incomplete };
}

export function isInstalled(cacheRoot: string, source: HfSource): { installed: boolean; bytes: number } {
  const dir = repoDir(cacheRoot, source.repo);
  const { bytes, incomplete } = blobBytes(dir);
  if (!existsSync(dir) || incomplete || existsSync(join(dir, UNFINISHED))) return { installed: false, bytes };
  let ref: string;
  try {
    ref = source.revision ?? readFileSync(join(dir, "refs", "main"), "utf8").trim();
  } catch {
    return { installed: false, bytes };
  }
  if (!/^[0-9a-f]{7,64}$/.test(ref)) return { installed: false, bytes };
  return { installed: snapshotComplete(listFiles(join(dir, "snapshots", ref)), source), bytes };
}

function hasOtherVersion(dir: string, source: HfSource): boolean {
  const snapshots = join(dir, "snapshots");
  return source.revision !== undefined && existsSync(snapshots) && readdirSync(snapshots).some((v) => v !== source.revision);
}

function putBackWholeSnapshot(cacheRoot: string, source: HfSource): boolean {
  const dir = repoDir(cacheRoot, source.repo);
  const main = join(dir, "refs", "main");
  if (!existsSync(main) || blobBytes(dir).incomplete) return false;
  try {
    const unfinished = readFileSync(main, "utf8").trim();
    const [whole] = readdirSync(join(dir, "snapshots"))
      .filter((sha) => /^[0-9a-f]{40}$/.test(sha) && sha !== unfinished && snapshotComplete(listFiles(join(dir, "snapshots", sha)), source))
      .sort((a, b) => statSync(join(dir, "snapshots", b)).mtimeMs - statSync(join(dir, "snapshots", a)).mtimeMs);
    if (whole === undefined) return false;
    writeFileSync(`${main}.engine`, whole);
    renameSync(`${main}.engine`, main);
    rmSync(join(dir, UNFINISHED), { force: true });
    return true;
  } catch {
    return false;
  }
}

export interface VoiceLibraryDeps {
  env: Record<string, string | undefined>;
  downloader?: VoiceModelDownloader;
  libraries?: VoiceLibraries;
  now?: () => number;
  log?: (line: string) => void;
}

export class VoiceModelLibrary {
  private readonly sources = librarySources();
  private readonly queue: string[] = [];
  private active: string | null = null;
  private stopper = new AbortController();
  private working = false;
  private removeOnceStopped = false;
  private closed = false;
  private readonly failures = new Map<string, string>();
  private idle: Promise<void> = Promise.resolve();
  private readonly cutShort = new Set<string>();
  private librariesWanted = false;
  private readyVoices: ReadonlySet<string> | undefined;
  private librariesChecked: { voices: string; at: number } | undefined;
  private checking: Promise<void> | undefined;

  constructor(private readonly deps: VoiceLibraryDeps) {}

  get canDownload(): boolean {
    return this.deps.downloader !== undefined;
  }

  knows(id: string): boolean {
    return this.sources.has(id) || (id === VOICE_LIBRARIES.id && this.deps.libraries !== undefined);
  }

  helpers(): readonly Omit<VoiceHelper, "source">[] {
    return this.deps.libraries ? [...VOICE_HELPERS, VOICE_LIBRARIES] : VOICE_HELPERS;
  }

  state(id: string): ModelState {
    if (id === VOICE_LIBRARIES.id && this.deps.libraries) return this.librariesState(this.deps.libraries);
    const source = this.sources.get(id);
    if (source === undefined) throw new Error(`unknown voice model ${id}`);
    if (source === null) return { state: "builtin" };
    const disk = this.onDisk(id, source);
    if (this.fetching(id)) return { state: "downloading", bytes: disk.bytes };
    if (this.queue.includes(id)) return { state: "queued", bytes: disk.bytes };
    if (disk.installed) return { state: "installed", bytes: disk.bytes };
    const failed = this.failures.get(id);
    if (failed !== undefined) return { state: "failed", bytes: disk.bytes, detail: failed };
    return { state: "missing", bytes: disk.bytes, ...(this.cutShort.has(id) ? { isCutShort: true } : {}) };
  }

  states(): Record<string, ModelState> {
    const shown = [...this.sources.keys()].filter((id) => id !== VOICE_PRINTS.id);
    return Object.fromEntries([...shown, ...(this.deps.libraries ? [VOICE_LIBRARIES.id] : [])].map((id) => [id, this.state(id)]));
  }

  isOffered(id: string): boolean {
    return !isRetired(id) || this.absent([id]).length === 0;
  }

  request(id: string): boolean {
    if (this.closed || !this.deps.downloader || !this.knows(id) || !this.isOffered(id)) return false;
    this.cutShort.delete(id);
    if (this.sources.get(id) === null) return true;
    if (id !== VOICE_LIBRARIES.id) {
      const s = this.state(id).state;
      if (s === "missing" || s === "failed") {
        this.failures.delete(id);
        this.queue.push(id);
      }
    }
    const nothingNew = this.queue.length === 0 && (this.fetching(VOICE_LIBRARIES.id) || this.librariesReady(this.voicesOnDisk()));
    if (this.deps.libraries && !nothingNew && id !== VOICE_PRINTS.id) {
      this.failures.delete(VOICE_LIBRARIES.id);
      this.librariesWanted = true;
    }
    if (!this.working) this.idle = this.drain();
    return true;
  }

  private onDisk(id: string, source: HfSource): { installed: boolean; bytes: number } {
    const cache = hfCacheRoot(this.deps.env);
    const disk = isInstalled(cache, source);
    if (disk.installed || this.active === id) return disk;
    return putBackWholeSnapshot(cache, source) ? isInstalled(cache, source) : disk;
  }

  private voicesOnDisk(): string[] {
    return VOICE_MODELS.filter((m) => m.stage === "tts" && m.source && this.onDisk(m.id, m.source).installed).map((m) => m.id);
  }

  private librariesReady(voices: readonly string[]): boolean {
    const ready = this.readyVoices;
    return ready !== undefined && voices.every((v) => ready.has(v));
  }

  private librariesState(libraries: VoiceLibraries): ModelState {
    if (this.fetching(VOICE_LIBRARIES.id)) return { state: "downloading", bytes: 0 };
    if (this.librariesWanted) return { state: "queued", bytes: 0 };
    const voices = this.voicesOnDisk();
    if (this.librariesReady(voices)) return { state: "installed", bytes: LIBRARIES_BYTES };
    const failed = this.failures.get(VOICE_LIBRARIES.id);
    if (!this.deps.downloader) return { state: "missing", bytes: 0 };
    const now = (this.deps.now ?? Date.now)();
    const last = this.librariesChecked;
    const fresh = last?.voices === voices.join();
    if (!this.checking && !(fresh && now - last.at < RECHECK_LIBRARIES_MS)) {
      this.checking = libraries.ready(voices).catch(() => false).then((ok) => {
        if (ok) {
          this.readyVoices = new Set(voices);
          this.failures.delete(VOICE_LIBRARIES.id);
        }
        this.librariesChecked = { voices: voices.join(), at: (this.deps.now ?? Date.now)() };
        this.checking = undefined;
      });
    }
    if (failed !== undefined) return { state: "failed", bytes: 0, detail: failed };
    return { state: fresh ? "missing" : "queued", bytes: 0 };
  }

  private fetching(id: string): boolean {
    return this.active === id && !this.stopper.signal.aborted;
  }

  usedBytes(): number {
    const cache = hfCacheRoot(this.deps.env);
    return [...this.sources.values()].reduce((sum, source) => sum + (source ? blobBytes(repoDir(cache, source.repo)).bytes : 0), 0);
  }

  absent(ids: readonly string[]): string[] {
    return ids.filter((id) => {
      const source = this.sources.get(id);
      return source !== undefined && source !== null && !this.onDisk(id, source).installed;
    });
  }

  stop(id: string): boolean {
    if (!this.knows(id)) return false;
    const at = this.queue.indexOf(id);
    if (at >= 0) this.queue.splice(at, 1);
    if (id === VOICE_LIBRARIES.id) this.librariesWanted = false;
    if (this.fetching(id)) {
      this.stopper.abort();
      this.deps.log?.(`[voice-models] ${id} stopped`);
    }
    if (this.queue.length === 0 && this.nothingOnDisk()) this.librariesWanted = false;
    return true;
  }

  choicesChanged(dropped: readonly string[], needed: readonly string[]): string[] {
    for (const id of dropped) {
      if (!this.fetching(id) && !this.queue.includes(id)) continue;
      this.stop(id);
      this.cutShort.add(id);
    }
    const again = needed.filter((id) => this.cutShort.has(id));
    for (const id of again) this.request(id);
    return again;
  }

  dropForgottenParts(needed: readonly string[]): void {
    const cache = hfCacheRoot(this.deps.env);
    const wanted = new Set(needed.filter((id) => this.isOffered(id)).map((id) => this.sources.get(id)?.repo));
    for (const source of this.sources.values()) {
      if (!source || wanted.has(source.repo)) continue;
      const dir = repoDir(cache, source.repo);
      try {
        if (existsSync(join(dir, UNFINISHED)) && !blobBytes(dir).incomplete) dropPartFiles(dir);
      } catch {
        this.deps.log?.("[voice-models] a part of an earlier download stays on the disk");
      }
    }
  }

  private nothingOnDisk(): boolean {
    const models = VOICE_MODELS.filter((m) => m.source).map((m) => m.id);
    return this.absent(models).length === models.length;
  }

  remove(id: string): { ok: true } | { ok: false; error: "unknown_model" | "busy" | "not_removable" } {
    const source = this.sources.get(id);
    if (source === undefined) return { ok: false, error: "unknown_model" };
    if (source === null || [...VOICE_HELPERS, VOICE_PRINTS].some((h) => h.id === id)) return { ok: false, error: "not_removable" };
    if (this.fetching(id) || this.queue.includes(id)) return { ok: false, error: "busy" };
    if (this.active === id) this.removeOnceStopped = true;
    removeRepo(hfCacheRoot(this.deps.env), source.repo);
    this.failures.delete(id);
    this.cutShort.delete(id);
    this.deps.log?.(`[voice-models] ${id} removed`);
    return { ok: true };
  }

  close(): Promise<void> {
    this.closed = true;
    this.queue.length = 0;
    this.librariesWanted = false;
    this.stopper.abort();
    return this.idle;
  }

  settled(): Promise<void> {
    return this.idle;
  }

  private async drain(): Promise<void> {
    const { downloader, libraries } = this.deps;
    if (!downloader) return;
    this.working = true;
    while (this.queue.length > 0 || this.librariesWanted) {
      const id = this.queue.shift();
      if (id !== undefined) {
        const source = this.sources.get(id);
        if (source) await this.fetch(id, (signal) => this.fetchModel(downloader, source, signal));
        continue;
      }
      this.librariesWanted = false;
      if (libraries) await this.fetch(VOICE_LIBRARIES.id, (signal) => this.fetchLibraries(libraries, signal));
    }
    this.working = false;
  }

  private async fetchModel(downloader: VoiceModelDownloader, source: HfSource, signal: AbortSignal): Promise<void> {
    const cache = hfCacheRoot(this.deps.env);
    const dir = repoDir(cache, source.repo);
    const unfinished = join(dir, UNFINISHED);
    if (hasOtherVersion(dir, source)) removeRepo(cache, source.repo);
    mkdirSync(dir, { recursive: true });
    writeFileSync(unfinished, "");
    try {
      await downloader.download(source, signal);
    } catch (e) {
      dropPartFiles(dir);
      if (this.removeOnceStopped) removeRepo(cache, source.repo);
      throw e;
    }
    dropPartFiles(dir);
    rmSync(unfinished, { force: true });
    if (!isInstalled(cache, source).installed) {
      throw new Error("download finished but some model files are missing");
    }
  }

  private async fetchLibraries(libraries: VoiceLibraries, signal: AbortSignal): Promise<void> {
    const voices = this.voicesOnDisk();
    await libraries.prepare(voices, signal);
    this.readyVoices = new Set(voices);
  }

  private async fetch(id: string, get: (signal: AbortSignal) => Promise<void>): Promise<void> {
    this.stopper = new AbortController();
    const { signal } = this.stopper;
    this.active = id;
    this.deps.log?.(`[voice-models] downloading ${id}`);
    try {
      await get(signal);
      this.deps.log?.(`[voice-models] ${id} downloaded`);
    } catch (e) {
      if (signal.aborted) return;
      const detail = e instanceof Error ? e.message : "download failed";
      this.failures.set(id, detail);
      this.deps.log?.(`[voice-models] ${id} failed: ${detail}`);
    } finally {
      this.active = null;
      this.removeOnceStopped = false;
    }
  }
}

const PASS_ENV = /^(PATH|HOME|USER|LANG|LC_[A-Z]+|TMPDIR|HF_HOME|HF_HUB_CACHE|XDG_CACHE_HOME|UV_[A-Z_]+|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy)$/;

export function downloadEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = { HF_HUB_DISABLE_TELEMETRY: "1" };
  for (const [k, v] of Object.entries(env)) if (v !== undefined && PASS_ENV.test(k)) out[k] = v;
  return out;
}

export const HF_HUB_REQUIREMENT = "huggingface_hub==2.6.0";

const SNAPSHOT_PY = "import sys\nfrom huggingface_hub import snapshot_download\nrepo, _, revision = sys.argv[1].partition('@')\nsnapshot_download(repo, revision=revision or None, allow_patterns=sys.argv[2:] or None)\n";

export function downloadArgv(source: HfSource, uv = "uv"): string[] {
  return [uv, "run", "--no-project", "--no-config", "--quiet", "--with", HF_HUB_REQUIREMENT, "python", "-I", "-c", SNAPSHOT_PY, source.revision === undefined ? source.repo : `${source.repo}@${source.revision}`, ...(source.include ?? [])];
}

const DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000;

async function runUv(argv: string[], env: Record<string, string | undefined>, timeoutMs: number, signal?: AbortSignal): Promise<number> {
  let group: ProcessGroup<"ignore", "ignore", "ignore">;
  try {
    group = startProcessGroup(argv, { cwd: tempDir(), env: downloadEnv(env), stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  } catch {
    throw new Error("uv is not installed (brew install uv)");
  }
  let stopped: Promise<boolean> | undefined;
  const stop = (): void => {
    stopped = group.stop();
    background(stopped, "voice-models");
  };
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  try {
    const code = await group.process.exited;
    await stopped;
    return code;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

const downloadFailed = (code: number): Error => new Error(`download failed (exit ${code}); check the network and disk space`);

export function uvDownloader(env: Record<string, string | undefined>, uv = "uv"): VoiceModelDownloader {
  return {
    async download(source, signal) {
      const code = await runUv(downloadArgv(source, uv), env, DOWNLOAD_TIMEOUT_MS, signal);
      if (code !== 0) throw downloadFailed(code);
    },
  };
}

const CHECK_TIMEOUT_MS = 60 * 1000;

export function uvLibraries(env: Record<string, string | undefined>, workerScript: string, uv = "uv"): VoiceLibraries {
  const run = [uv, "run", "--quiet"];
  return {
    async ready(voices) {
      return (await runUv([...run, "--offline", "--script", workerScript, "--check", ...voices], env, CHECK_TIMEOUT_MS)) === 0;
    },
    async prepare(voices, signal) {
      const code = await runUv([...run, "--script", workerScript, "--prepare", ...voices], env, DOWNLOAD_TIMEOUT_MS, signal);
      if (code !== 0) throw downloadFailed(code);
    },
  };
}
