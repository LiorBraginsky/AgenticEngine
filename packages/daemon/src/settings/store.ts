/**
 * SettingsStore: <dataDir>/settings.json, read at boot and written by PUT /settings.
 *
 * - A missing file means defaults. An unreadable or invalid file also yields defaults,
 *   plus `loadError` so the screen can say so; the file is left untouched until the
 *   user saves (so a hand edit with a typo is not wiped on start).
 * - Writes are atomic (temp file + rename) with mode 0600.
 * - Subscribers hear every saved change, so live parts (reply language, presence) can
 *   follow without a restart. Model and endpoint changes still need a restart: the model
 *   layer reads its config once at boot (spec S2, "Role config").
 */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultSettings, parseSettings, type EngineSettings } from "./schema.js";

export const SETTINGS_FILENAME = "settings.json";

export type SettingsListener = (next: EngineSettings, prev: EngineSettings) => void;

export type SaveResult = { ok: true; settings: EngineSettings } | { ok: false; issues: string[] };

export class SettingsStore {
  private readonly path: string;
  private current: EngineSettings;
  private readonly listeners = new Set<SettingsListener>();
  /** Set when the file on disk could not be used at load time. */
  readonly loadError: string | null;

  constructor(dataDir: string) {
    this.path = join(dataDir, SETTINGS_FILENAME);
    const loaded = SettingsStore.read(this.path);
    this.current = loaded.settings;
    this.loadError = loaded.error;
    if (loaded.error) console.error(`[settings] ${loaded.error}; using defaults until settings are saved`);
  }

  private static read(path: string): { settings: EngineSettings; error: string | null } {
    if (!existsSync(path)) return { settings: defaultSettings(), error: null };
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return { settings: defaultSettings(), error: `${SETTINGS_FILENAME} is not valid JSON` };
    }
    const r = parseSettings(json);
    if (!r.ok) return { settings: defaultSettings(), error: `${SETTINGS_FILENAME} is invalid: ${r.issues.join("; ")}` };
    return { settings: r.value, error: null };
  }

  get(): EngineSettings {
    return structuredClone(this.current);
  }

  /** Validate, write atomically, then notify. Never throws on bad input. */
  save(input: unknown): SaveResult {
    const r = parseSettings(input);
    if (!r.ok) return r;
    const tmp = `${this.path}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify(r.value, null, 2)}\n`, { mode: 0o600 });
      chmodSync(tmp, 0o600); // the mode option applies only when the file is created
      renameSync(tmp, this.path);
    } catch (err: unknown) {
      return { ok: false, issues: [`could not write ${SETTINGS_FILENAME}: ${err instanceof Error ? err.message : String(err)}`] };
    }
    const prev = this.current;
    this.current = r.value;
    for (const l of this.listeners) {
      try {
        l(this.get(), structuredClone(prev));
      } catch (err: unknown) {
        console.error("[settings] listener failed:", err instanceof Error ? err.message : String(err));
      }
    }
    return { ok: true, settings: this.get() };
  }

  /** Returns an unsubscribe function. */
  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
