import { background, changedAt, DownloadError, downloadToFile, ensureDir, listFiles, removeFile, type DownloadOptions } from "@agentic/kernel";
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
  download?: (url: string, dest: string, opts: DownloadOptions) => Promise<void>;
  log?: (line: string) => void;
}

const STILL_WRITTEN_MS = 10 * 60 * 1000;

const FAILED: Record<DownloadError["reason"], string> = {
  http: "The download did not go through. Check the connection and try again.",
  size: "The file was not the expected size. Try again.",
  sha256: "The file did not match its checksum and was deleted.",
  aborted: "The download was stopped.",
  io: "The file could not be written. Is the disk full?",
};

export function engineModelsInUse(s: Pick<EngineSettings, "models">): Set<string> {
  const out = new Set<string>();
  for (const ref of Object.values(s.models)) {
    if (ref === null || !ref.endsWith(`@${ENGINE_SERVER.name}`)) continue;
    out.add(ref.slice(ref.indexOf(":") + 1, ref.lastIndexOf("@")));
  }
  return out;
}

export const servedId = (m: Pick<EngineModel, "file">): string => m.file.slice(0, -MODEL_FILE_SUFFIX.length);

export class EngineModelLibrary {
  private readonly busy = new Map<string, EngineModelState>();
  private readonly queue: EngineModel[] = [];
  private running = false;
  private readonly picked = new Map<string, EngineModel>();

  constructor(private readonly opts: EngineModelLibraryOptions) {}

  catalogue(): EngineModel[] {
    const known = [...ENGINE_MODELS, ...[...this.picked.values()].filter((p) => !ENGINE_MODELS.some((m) => m.file === p.file))];
    const files = new Set(known.map((m) => m.file));
    const earlier = this.opts.server.models().filter((f) => !files.has(f.name)).map((f): EngineModel => {
      const stem = f.name.slice(0, -MODEL_FILE_SUFFIX.length);
      return { id: `file:${stem}`, name: stem, file: f.name, url: "", bytes: f.bytes, sha256: "", licence: "", licenceUrl: "", recommended: false, note: "Downloaded from the catalogue." };
    });
    return [...known, ...earlier];
  }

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

  usedBytes(): number {
    const ours = listFiles(this.opts.modelsDir).filter((f) => [MODEL_FILE_SUFFIX, `${MODEL_FILE_SUFFIX}.part`].some((end) => f.name.endsWith(end)));
    return ours.reduce((sum, f) => sum + f.bytes, 0);
  }

  dropForgottenParts(): void {
    for (const f of listFiles(this.opts.modelsDir).filter((f) => f.name.endsWith(`${MODEL_FILE_SUFFIX}.part`))) {
      const path = join(this.opts.modelsDir, f.name);
      if (Date.now() - (changedAt(path) ?? Infinity) < STILL_WRITTEN_MS) continue;
      try {
        removeFile(path);
      } catch {
        this.opts.log?.("[engine-models] a part of an earlier download stays on the disk");
      }
    }
  }

  request(id: string): boolean {
    const m = this.catalogue().find((e) => e.id === id);
    const st = this.states()[id];
    if (!m || m.url === "" || !this.canDownload || st === undefined || st.state === "installed" || st.state === "queued" || st.state === "downloading") return false;
    this.busy.set(id, { state: "queued", bytes: m.bytes });
    this.queue.push(m);
    background(this.drain(), "engine-models");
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
    background(this.opts.server.restart(), "engine-models");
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
