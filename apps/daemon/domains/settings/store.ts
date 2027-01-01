import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathExists, readText, writeFileAtomic } from "@agentic/kernel";
import { nothingRead, readSections, sameDamage, type SettingsRead, unreadWith } from "./damaged-file.js";
import { defaultSettings, listAllowedModel, neverRemembers, parseSettings, pausedInUse, resumeInUse, type EngineSettings } from "./schema.js";
import { hasRemoteServer, serversWithOldKeys, type ServerKeys } from "./server-keys.js";

export const SETTINGS_FILENAME = "settings.json";

export type SettingsListener = (next: EngineSettings, prev: EngineSettings) => void;

export type SaveResult = { ok: true; settings: EngineSettings } | { ok: false; issues: string[]; conflict?: true };

export interface SaveOptions {
  ifRevision?: readonly string[];
}

function revisionOf(s: EngineSettings): string {
  return createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 16);
}

interface Loaded {
  settings: EngineSettings;
  serverKeys: ServerKeys;
  error: string | null;
  damaged?: { text: string; dropped: string[]; models: unknown };
}

export class SettingsStore {
  private readonly path: string;
  private current: EngineSettings;
  private rev: string;
  private damaged: Loaded["damaged"];
  private unread: boolean;
  private unreadModels: unknown;
  private readonly serverKeys: ServerKeys;
  private readonly listeners = new Set<SettingsListener>();
  readonly loadError: string | null;

  constructor(dataDir: string, private readonly now: () => number = Date.now) {
    this.path = join(dataDir, SETTINGS_FILENAME);
    const loaded = SettingsStore.read(this.path);
    this.serverKeys = loaded.serverKeys;
    this.current = this.withServerKeys(loaded.settings);
    this.rev = revisionOf(this.current);
    this.loadError = loaded.error;
    this.damaged = loaded.damaged;
    this.unreadModels = loaded.damaged?.models ?? null;
    this.unread = loaded.damaged?.dropped.includes("models") === true;
    if (loaded.error) console.error(`[settings] ${loaded.error}; what could be read is kept, the rest is at its default`);
  }

  private static read(path: string): Loaded {
    if (!pathExists(path)) return { settings: defaultSettings(), serverKeys: {}, error: null };
    const text = readText(path);
    const damaged = ({ settings, dropped }: SettingsRead, error: string, models: unknown): Loaded => ({
      settings,
      serverKeys: dropped.includes("endpoints") || dropped.includes("serverKeys") ? {} : (settings.serverKeys ?? serversWithOldKeys(settings)),
      error,
      damaged: { text, dropped, models },
    });
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return damaged(nothingRead([]), `${SETTINGS_FILENAME} is not valid JSON`, null);
    }
    const r = readSections(json);
    if (r.settings.memory.facts === null && neverRemembers(json)) r.settings.memory.facts = "off";
    const read = { ...r, settings: resumeInUse(listAllowedModel(r.settings), r.dropped.includes("models")) };
    if (r.issues.length === 0) return { settings: read.settings, serverKeys: read.settings.serverKeys ?? serversWithOldKeys(read.settings), error: null };
    return damaged(read, `${SETTINGS_FILENAME} is invalid: ${r.issues.join("; ")}`, (json as { models?: unknown } | null)?.models ?? null);
  }

  get(): EngineSettings {
    return structuredClone(this.current);
  }

  revision(): string {
    return this.rev;
  }

  private withServerKeys(s: EngineSettings): EngineSettings {
    const own = { ...s };
    delete own.serverKeys;
    return hasRemoteServer(own) ? { ...own, serverKeys: { ...this.serverKeys } } : own;
  }

  save(input: unknown, opts: SaveOptions = {}): SaveResult {
    const wanted = opts.ifRevision;
    if (wanted !== undefined && !wanted.includes("*") && !wanted.includes(this.rev)) {
      return { ok: false, conflict: true, issues: ["settings changed since they were read"] };
    }
    const parsed = parseSettings(typeof input === "object" && input !== null && !Array.isArray(input) ? { ...input, serverKeys: undefined } : input);
    if (!parsed.ok) return parsed;
    const r = { ok: true as const, value: this.withServerKeys(parsed.value) };
    const unread = this.unread && r.value.models.brain === null;
    const paused = pausedInUse(r.value, unread);
    if (paused.length > 0) return { ok: false, issues: paused.map((ref) => `myModels: ${ref} is paused, so it can't answer or remember until it is resumed`) };
    const was = this.current.memory;
    const starts = r.value.memory.summaries === "on" && (was.summaries !== "on" || was.since === null);
    r.value.memory.since = starts ? this.now() : was.since;
    try {
      this.keepDamagedCopy();
      const unreadModels = unread ? unreadWith(this.unreadModels, r.value.models.memory, this.current.models.memory !== null) : null;
      const file = unread ? { ...r.value, models: unreadModels } : r.value;
      writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, temp: "fixed" });
      this.unreadModels = unreadModels;
    } catch (err: unknown) {
      return { ok: false, issues: [`could not write ${SETTINGS_FILENAME}: ${err instanceof Error ? err.message : String(err)}`] };
    }
    this.unread = unread;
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

  modelsUnread(): boolean {
    return this.unread;
  }

  private keepDamagedCopy(): void {
    if (this.damaged === undefined) return;
    const { text, dropped, models } = this.damaged;
    const copy = `${this.path}.bad`;
    const onlyModelsStillWait = dropped.length === 1 && dropped[0] === "models" && pathExists(copy) && sameDamage(readText(copy), models, this.current.models.memory !== null);
    if (!onlyModelsStillWait) writeFileAtomic(copy, text, { mode: 0o600, temp: "fixed" });
    this.damaged = undefined;
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
