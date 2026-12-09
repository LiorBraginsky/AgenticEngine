/**
 * UI preferences owned by the overlay: presence choice + first-run flag.
 *
 * Stored in localStorage (shared by the overlay's windows: same origin). Everything read
 * back is parsed against an allowlist before use: storage is a trust boundary too.
 * When the settings window/daemon settings land, they can call setPresencePref().
 */
import { CHARACTER_IDS, PRESENCE_MODES, type CharacterId, type PresenceMode } from "./presets.js";

export interface PresencePref {
  readonly mode: PresenceMode;
  readonly character: CharacterId;
}

export const DEFAULT_PRESENCE: PresencePref = { mode: "orb", character: "ember" };

export const PRESENCE_KEY = "engine.ui.presence";
export const FIRST_RUN_KEY = "engine.ui.onboarded";

/** Minimal Storage surface so tests can pass a fake. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isMode(v: unknown): v is PresenceMode {
  return typeof v === "string" && (PRESENCE_MODES as readonly string[]).includes(v);
}
function isCharacter(v: unknown): v is CharacterId {
  return typeof v === "string" && (CHARACTER_IDS as readonly string[]).includes(v);
}

/** Parse an unknown value into a PresencePref, falling back field-by-field to defaults. */
export function parsePresencePref(raw: unknown): PresencePref {
  if (raw === null || typeof raw !== "object") return DEFAULT_PRESENCE;
  const r = raw as { mode?: unknown; character?: unknown };
  return {
    mode: isMode(r.mode) ? r.mode : DEFAULT_PRESENCE.mode,
    character: isCharacter(r.character) ? r.character : DEFAULT_PRESENCE.character,
  };
}

/** Strict parse: undefined unless both fields are known (e.g. a newer Engine's new mode). */
export function parsePresencePrefStrict(raw: unknown): PresencePref | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const r = raw as { mode?: unknown; character?: unknown };
  return isMode(r.mode) && isCharacter(r.character) ? { mode: r.mode, character: r.character } : undefined;
}

/** Whether the user ever stored a presence on this Mac (vs. running on the default). */
export function hasLocalPresence(store: KeyValueStore): boolean {
  return store.getItem(PRESENCE_KEY) !== null;
}

export function getPresencePref(store: KeyValueStore): PresencePref {
  const text = store.getItem(PRESENCE_KEY);
  if (text === null) return DEFAULT_PRESENCE;
  try {
    return parsePresencePref(JSON.parse(text));
  } catch {
    return DEFAULT_PRESENCE;
  }
}

export function setPresencePref(store: KeyValueStore, pref: PresencePref): PresencePref {
  const clean = parsePresencePref(pref);
  store.setItem(PRESENCE_KEY, JSON.stringify(clean));
  return clean;
}

/** The order the quick toggle (⌘. in the panel) walks through. */
const CYCLE: readonly PresencePref[] = [
  { mode: "orb", character: "ember" },
  { mode: "character", character: "ember" },
  { mode: "character", character: "bit" },
  { mode: "voice-only", character: "ember" },
];

export function nextPresencePref(current: PresencePref): PresencePref {
  const i = CYCLE.findIndex(
    (p) => p.mode === current.mode && (p.mode !== "character" || p.character === current.character),
  );
  const next = CYCLE[(i + 1) % CYCLE.length] ?? DEFAULT_PRESENCE;
  // Keep the user's character choice when toggling through orb / voice-only.
  return next.mode === "character" ? next : { mode: next.mode, character: current.character };
}

export function isOnboarded(store: KeyValueStore): boolean {
  return store.getItem(FIRST_RUN_KEY) === "1";
}

export function markOnboarded(store: KeyValueStore): void {
  store.setItem(FIRST_RUN_KEY, "1");
}
