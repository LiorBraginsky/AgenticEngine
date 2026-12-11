/**
 * Presence ↔ Engine settings (GET/PUT /settings, PR 148).
 *
 * Runtime state shared with the daemon (gate 2):
 *   - the Engine's settings.presence (read by GET, written by a whole-settings PUT),
 *   - the overlay's local copy (localStorage via prefs.ts), painted at boot,
 *   - the settings window, which saves the whole settings object.
 * Rules:
 *   - a pick made here (onboarding) wins until the Engine has taken it: a pull never
 *     reverts an unsynced local pick, and writes are serialized, latest wins;
 *   - first pull after upgrade: if the Engine still has the default and the user had a
 *     local choice, the local choice is pushed (migration), not overwritten;
 *   - an Engine value the overlay doesn't know is ignored, never coerced to the default.
 */
import { loadSettings, saveSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_PRESENCE, parsePresencePrefStrict, type PresencePref } from "./prefs.js";

export function samePresence(a: PresencePref, b: PresencePref): boolean {
  return a.mode === b.mode && a.character === b.character;
}

/** A presence read from the Engine; `legacy` when it was the removed "character" look. */
export type EnginePresence = PresencePref & { readonly legacy?: true };

/** A stored value still on the "character" look (removed 2026-12-11; it reads as the orb). */
function isLegacyPresence(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && (raw as { mode?: unknown }).mode === "character";
}

/** The presence the Engine has, or undefined when it can't be read or isn't known here. */
export async function readEnginePresence(api: SettingsApiDeps): Promise<EnginePresence | undefined> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return undefined;
  const raw: unknown = r.view.settings.presence;
  const pref = parsePresencePrefStrict(raw);
  return pref !== undefined && isLegacyPresence(raw) ? { ...pref, legacy: true } : pref;
}

/**
 * Store a presence in the Engine without touching other settings: read the current
 * settings, replace only `presence`, write back. Returns whether the Engine has it.
 */
export async function writeEnginePresence(api: SettingsApiDeps, pref: PresencePref): Promise<boolean> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return false;
  const current = parsePresencePrefStrict(r.view.settings.presence);
  // A stored "character" (removed 2026-12-11) reads as the orb but is still written over.
  if (current !== undefined && !isLegacyPresence(r.view.settings.presence) && samePresence(current, pref)) return true;
  const saved = await saveSettings(api, { ...r.view.settings, presence: { mode: pref.mode, character: pref.character } });
  return saved.kind === "ok";
}

export interface PresenceSyncDeps {
  read(): Promise<EnginePresence | undefined>;
  write(pref: PresencePref): Promise<boolean>;
  /** What the overlay shows now. */
  local(): PresencePref;
  /** Whether the user ever stored a choice locally (migration rule). */
  hadLocalChoice: boolean;
  /** Show (and store locally) a presence that came from the Engine. */
  applyFromEngine(pref: PresencePref): void;
}

export class PresenceSync {
  private dirty = false;              // a local pick the Engine hasn't confirmed yet
  private queued: PresencePref | undefined;
  private writing: Promise<void> | undefined;
  private firstPull = true;

  constructor(private readonly deps: PresenceSyncDeps) {}

  /** The user picked a presence here: store it in the Engine (serialized, latest wins). */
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
        if (!ok) return; // stay dirty; the next pull retries with the latest local pick
        if (this.queued === undefined) this.dirty = false;
      }
    } finally {
      this.writing = undefined;
    }
  }

  /** Boot / focus: bring the Engine's value in, unless a local pick is still unsynced. */
  async pull(): Promise<void> {
    if (this.writing !== undefined) return;
    if (this.dirty) {
      await this.choose(this.deps.local());
      return;
    }
    const fromEngine = await this.deps.read();
    if (fromEngine === undefined || this.dirty || this.writing !== undefined) return;
    const local = this.deps.local();
    // A legacy look was a real choice, not the untouched default: it is not a migration case.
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
    // Same look on both sides but the Engine still says "character": store it as the orb.
    else if (fromEngine.legacy === true) await this.choose(local);
  }

  /** The settings window saved: the Engine already has this value, nothing to push. */
  engineSaved(pref: PresencePref): void {
    this.firstPull = false;
    if (this.writing !== undefined || this.dirty) return; // a newer local pick is on its way
    if (!samePresence(this.deps.local(), pref)) this.deps.applyFromEngine(pref);
  }
}
