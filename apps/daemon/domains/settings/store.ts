import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathExists, readText, writeFileAtomic } from "@agentic/kernel";
import { defaultSettings, listAllowedModel, neverRemembers, parseSettings, parseSettingsFile, type EngineSettings } from "./schema.js";

export const SETTINGS_FILENAME = "settings.json";

export type SettingsListener = (next: EngineSettings, prev: EngineSettings) => void;

export type SaveResult = { ok: true; settings: EngineSettings } | { ok: false; issues: string[]; conflict?: true };

export interface SaveOptions {
  ifRevision?: readonly string[];
}

function revisionOf(s: EngineSettings): string {
  return createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 16);
}

const unreadable = (): EngineSettings => ({ ...defaultSettings(), tasks: { mode: "manual", keepAwake: false } });

export class SettingsStore {
  private readonly path: string;
  private current: EngineSettings;
  private rev: string;
  private readonly listeners = new Set<SettingsListener>();
  readonly loadError: string | null;

  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(dataDir, SETTINGS_FILENAME);
    const loaded = SettingsStore.read(this.path);
    this.current = loaded.settings;
    this.rev = revisionOf(this.current);
    this.loadError = loaded.error;
    if (loaded.error) console.error(`[settings] ${loaded.error}; using defaults until settings are saved`);
  }

  private static read(path: string): { settings: EngineSettings; error: string | null } {
    if (!pathExists(path)) return { settings: defaultSettings(), error: null };
    let json: unknown;
    try {
      json = JSON.parse(readText(path));
    } catch {
      return { settings: unreadable(), error: `${SETTINGS_FILENAME} is not valid JSON` };
    }
    const r = parseSettingsFile(json);
    if (!r.ok) return { settings: unreadable(), error: `${SETTINGS_FILENAME} is invalid: ${r.issues.join("; ")}` };
    if (r.value.memory.facts === null && neverRemembers(json)) r.value.memory.facts = "off";
    return { settings: listAllowedModel(r.value), error: null };
  }

  get(): EngineSettings {
    return structuredClone(this.current);
  }

  revision(): string {
    return this.rev;
  }

  save(input: unknown, opts: SaveOptions = {}): SaveResult {
    const wanted = opts.ifRevision;
    if (wanted !== undefined && !wanted.includes("*") && !wanted.includes(this.rev)) {
      return { ok: false, conflict: true, issues: ["settings changed since they were read"] };
    }
    const r = parseSettings(input);
    if (!r.ok) return r;
    const was = this.current.memory;
    const starts = r.value.memory.summaries === "on" && (was.summaries !== "on" || was.since === null);
    r.value.memory.since = starts ? this.now() : was.since;
    try {
      writeFileAtomic(this.path, `${JSON.stringify(r.value, null, 2)}\n`, { mode: 0o600, temp: "fixed" });
    } catch (err: unknown) {
      return { ok: false, issues: [`could not write ${SETTINGS_FILENAME}: ${err instanceof Error ? err.message : String(err)}`] };
    }
    const prev = this.current;
    this.current = r.value;
    this.rev = revisionOf(r.value);
    for (const l of this.listeners) {
      try {
        l(this.get(), structuredClone(prev));
      } catch (err: unknown) {
        console.error("[settings] listener failed:", err instanceof Error ? err.message : String(err));
      }
    }
    return { ok: true, settings: this.get() };
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
