/**
 * SettingsStore: <dataDir>/settings.json, read at boot and written by PUT /settings.
 *
 * - A missing file means defaults. An unreadable or invalid file also yields defaults,
 *   plus `loadError` so the screen can say so; the file is left untouched until the
 *   user saves (so a hand edit with a typo is not wiped on start).
 * - Writes are atomic (temp file + rename) with mode 0600.
 * - Subscribers hear every saved change, so everything follows without a restart: the
 *   daemon re-layers the model env names and rebuilds the brain and memory role
 *   (index.ts); voice and presence read the store directly.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultSettings, parseSettings, type EngineSettings } from "./schema.js";

export const SETTINGS_FILENAME = "settings.json";

export type SettingsListener = (next: EngineSettings, prev: EngineSettings) => void;

/** `conflict` marks a write refused because the writer's copy was stale (nothing was checked or written). */
export type SaveResult = { ok: true; settings: EngineSettings } | { ok: false; issues: string[]; conflict?: true };

export interface SaveOptions {
  /**
   * The revision the writer read. When given and it is not the current one, nothing is written.
   * Several values (an If-Match list) match when any of them is current; "*" always matches.
   */
  ifRevision?: readonly string[];
}

/** A short name for one settings content: equal contents have equal revisions, also across restarts. */
function revisionOf(s: EngineSettings): string {
  return createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 16);
}

export class SettingsStore {
  private readonly path: string;
  private current: EngineSettings;
  private rev: string;
  private readonly listeners = new Set<SettingsListener>();
  /** Set when the file on disk could not be used at load time. */
  readonly loadError: string | null;

  constructor(dataDir: string) {
    this.path = join(dataDir, SETTINGS_FILENAME);
    const loaded = SettingsStore.read(this.path);
    this.current = loaded.settings;
    this.rev = revisionOf(this.current);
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

  /**
   * The revision of the settings in memory (what `get` returns), not of the file: after a
   * load error the two differ until the first save.
   */
  revision(): string {
    return this.rev;
  }

  /**
   * Validate, write atomically, then notify. Never throws on bad input. The revision check and
   * the write are one synchronous step, so no other request can get between them.
   */
  save(input: unknown, opts: SaveOptions = {}): SaveResult {
    const wanted = opts.ifRevision;
    if (wanted !== undefined && !wanted.includes("*") && !wanted.includes(this.rev)) {
      return { ok: false, conflict: true, issues: ["settings changed since they were read"] };
    }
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

  /** Returns an unsubscribe function. */
  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
