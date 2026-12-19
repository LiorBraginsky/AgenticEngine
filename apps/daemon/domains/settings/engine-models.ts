/**
 * The models Engine runs itself: downloads into its own server's folder (pinned size and
 * SHA-256 through the kernel's download door), one at a time, with progress; removal. After a
 * change the server starts again so it sees the folder (models/model-server.ts).
 */
import { DownloadError, downloadToFile, ensureDir, removeFile, type DownloadOptions } from "@agentic/kernel";
import { join } from "node:path";
import { MODEL_FILE_SUFFIX, type ModelServer } from "../models/index.js";
import { ENGINE_MODELS, ENGINE_SERVER, type EngineModel } from "./catalog.js";
import type { EngineSettings } from "./schema.js";

export type EngineModelState =
  | { state: "installed"; bytes: number }
  | { state: "missing"; bytes: number }
  | { state: "queued"; bytes: number }
  | { state: "downloading"; bytes: number; done: number }
  | { state: "failed"; bytes: number; detail: string };

export interface EngineModelLibraryOptions {
  server: Pick<ModelServer, "available" | "models" | "restart">;
  modelsDir: string;
  /** Tests inject a fake. */
  download?: (url: string, dest: string, opts: DownloadOptions) => Promise<void>;
  log?: (line: string) => void;
}

const FAILED: Record<DownloadError["reason"], string> = {
  http: "The download did not go through. Check the connection and try again.",
  size: "The file was not the expected size. Try again.",
  sha256: "The file did not match its checksum and was deleted.",
  aborted: "The download was stopped.",
  io: "The file could not be written. Is the disk full?",
};

/** The model id a role names on Engine's server (`openai-compat:<id>@engine`), per role. */
export function engineModelsInUse(s: Pick<EngineSettings, "models">): Set<string> {
  const out = new Set<string>();
  for (const ref of Object.values(s.models)) {
    if (ref === null || !ref.endsWith(`@${ENGINE_SERVER.name}`)) continue;
    out.add(ref.slice(ref.indexOf(":") + 1, ref.lastIndexOf("@")));
  }
  return out;
}

/** The id the server gives a file: its name without `.gguf`. */
export const servedId = (m: Pick<EngineModel, "file">): string => m.file.slice(0, -MODEL_FILE_SUFFIX.length);

export class EngineModelLibrary {
  private readonly busy = new Map<string, EngineModelState>();
  private readonly queue: EngineModel[] = [];
  private running = false;
  /** Catalogue picks this run (queued, downloading or failed); on disk they list themselves. */
  private readonly picked = new Map<string, EngineModel>();

  constructor(private readonly opts: EngineModelLibraryOptions) {}

  /**
   * Every model to show: Engine's list, catalogue picks, then any other GGUF in the folder
   * (downloaded from the catalogue in an earlier run), named by its file.
   */
  catalogue(): EngineModel[] {
    const known = [...ENGINE_MODELS, ...[...this.picked.values()].filter((p) => !ENGINE_MODELS.some((m) => m.file === p.file))];
    const files = new Set(known.map((m) => m.file));
    const earlier = this.opts.server.models().filter((f) => !files.has(f.name)).map((f): EngineModel => {
      const stem = f.name.slice(0, -MODEL_FILE_SUFFIX.length);
      return { id: `file:${stem}`, name: stem, file: f.name, url: "", bytes: f.bytes, sha256: "", licence: "", licenceUrl: "", recommended: false, note: "Downloaded from the catalogue." };
    });
    return [...known, ...earlier];
  }

  /** Queue a catalogue pick (hub-catalog.ts pinned its file). False as request() is. */
  add(model: EngineModel): boolean {
    const same = this.catalogue().find((m) => m.file === model.file);
    if (same !== undefined) return this.request(same.id);
    this.picked.set(model.id, model);
    return this.request(model.id);
  }

  get canDownload(): boolean {
    return this.opts.server.available;
  }

  knows(id: string): boolean {
    return this.catalogue().some((m) => m.id === id);
  }

  states(): Record<string, EngineModelState> {
    const files = new Set(this.opts.server.models().map((f) => f.name));
    return Object.fromEntries(
      this.catalogue().map((m) => [m.id, this.busy.get(m.id) ?? (files.has(m.file) ? { state: "installed", bytes: m.bytes } : { state: "missing", bytes: m.bytes })]),
    );
  }

  /** Queue a download. False when it is already there, queued or running. */
  request(id: string): boolean {
    const m = this.catalogue().find((e) => e.id === id);
    const st = this.states()[id];
    if (!m || m.url === "" || !this.canDownload || st === undefined || st.state === "installed" || st.state === "queued" || st.state === "downloading") return false;
    this.busy.set(id, { state: "queued", bytes: m.bytes });
    this.queue.push(m);
    void this.drain();
    return true;
  }

  remove(id: string, inUse: Set<string>): { ok: true } | { ok: false; error: "unknown_model" | "in_use" | "busy" } {
    const m = this.catalogue().find((e) => e.id === id);
    if (!m) return { ok: false, error: "unknown_model" };
    const st = this.busy.get(id);
    if (st && (st.state === "queued" || st.state === "downloading")) return { ok: false, error: "busy" };
    if (inUse.has(servedId(m))) return { ok: false, error: "in_use" };
    removeFile(join(this.opts.modelsDir, m.file));
    this.busy.delete(id);
    this.picked.delete(id);
    void this.opts.server.restart();
    return { ok: true };
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let m = this.queue.shift(); m !== undefined; m = this.queue.shift()) {
        const model = m;
        this.busy.set(model.id, { state: "downloading", bytes: model.bytes, done: 0 });
        this.opts.log?.(`[engine-models] downloading ${model.id}`);
        try {
          ensureDir(this.opts.modelsDir);
          await (this.opts.download ?? downloadToFile)(model.url, join(this.opts.modelsDir, model.file), {
            bytes: model.bytes,
            sha256: model.sha256,
            progressEveryBytes: 8 << 20,
            onProgress: (done) => this.busy.set(model.id, { state: "downloading", bytes: model.bytes, done }),
          });
          this.busy.delete(model.id);
          this.opts.log?.(`[engine-models] ${model.id} ready`);
          await this.opts.server.restart();
        } catch (err: unknown) {
          const detail = err instanceof DownloadError ? FAILED[err.reason] : FAILED.io;
          this.busy.set(model.id, { state: "failed", bytes: model.bytes, detail });
          this.opts.log?.(`[engine-models] ${model.id} failed (${err instanceof DownloadError ? err.reason : "error"})`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
