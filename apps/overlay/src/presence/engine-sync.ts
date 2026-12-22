import { loadSettings, updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_PRESENCE, parsePresencePrefStrict, type PresencePref } from "./prefs.js";

export function samePresence(a: PresencePref, b: PresencePref): boolean {
  return a.mode === b.mode && a.character === b.character;
}

export type EnginePresence = PresencePref & { readonly legacy?: true };

function isLegacyPresence(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && (raw as { mode?: unknown }).mode === "character";
}

export async function readEnginePresence(api: SettingsApiDeps): Promise<EnginePresence | undefined> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return undefined;
  const raw: unknown = r.view.settings.presence;
  const pref = parsePresencePrefStrict(raw);
  return pref !== undefined && isLegacyPresence(raw) ? { ...pref, legacy: true } : pref;
}

export async function writeEnginePresence(api: SettingsApiDeps, pref: PresencePref): Promise<boolean> {
  const saved = await updateSettings(api, ({ settings }) => {
    const current = parsePresencePrefStrict(settings.presence);
    if (current !== undefined && !isLegacyPresence(settings.presence) && samePresence(current, pref)) return null;
    return { ...settings, presence: { mode: pref.mode, character: pref.character } };
  });
  return saved.kind === "ok" || saved.kind === "unchanged";
}

export interface PresenceSyncDeps {
  read(): Promise<EnginePresence | undefined>;
  write(pref: PresencePref): Promise<boolean>;
  local(): PresencePref;
  hadLocalChoice: boolean;
  applyFromEngine(pref: PresencePref): void;
}

export class PresenceSync {
  private dirty = false;
  private queued: PresencePref | undefined;
  private writing: Promise<void> | undefined;
  private firstPull = true;

  constructor(private readonly deps: PresenceSyncDeps) {}

  choose(pref: PresencePref): Promise<void> {
    this.dirty = true;
    this.queued = pref;
    this.writing ??= this.drain();
    return this.writing;
  }

  private async drain(): Promise<void> {
    try {
      while (this.queued !== undefined) {
        const p = this.queued;
        this.queued = undefined;
        const ok = await this.deps.write(p);
        if (!ok) return;
        if (this.queued === undefined) this.dirty = false;
      }
    } finally {
      this.writing = undefined;
    }
  }

  async pull(): Promise<void> {
    if (this.writing !== undefined) return;
    if (this.dirty) {
      await this.choose(this.deps.local());
      return;
    }
    const fromEngine = await this.deps.read();
    if (fromEngine === undefined || this.dirty || this.writing !== undefined) return;
    const local = this.deps.local();
    const migrate =
      this.firstPull && this.deps.hadLocalChoice && fromEngine.legacy !== true &&
      samePresence(fromEngine, DEFAULT_PRESENCE) && !samePresence(local, fromEngine);
    this.firstPull = false;
    if (migrate) {
      await this.choose(local);
      return;
    }
    const shown: PresencePref = { mode: fromEngine.mode, character: fromEngine.character };
    if (!samePresence(local, shown)) this.deps.applyFromEngine(shown);
    else if (fromEngine.legacy === true) await this.choose(local);
  }

  engineSaved(pref: PresencePref): void {
    this.firstPull = false;
    if (this.writing !== undefined || this.dirty) return;
    if (!samePresence(this.deps.local(), pref)) this.deps.applyFromEngine(pref);
  }
}
