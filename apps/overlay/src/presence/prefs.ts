import { CHARACTER_IDS, PRESENCE_MODES, type CharacterId, type PresenceMode } from "./presets.js";

export interface PresencePref {
  readonly mode: PresenceMode;
  readonly character: CharacterId;
}

export const DEFAULT_PRESENCE: PresencePref = { mode: "orb", character: "ember" };

export const PRESENCE_KEY = "engine.ui.presence";
export const FIRST_RUN_KEY = "engine.ui.onboarded";
export const MEMORY_ASKED_KEY = "engine.ui.memory-asked";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isMode(v: unknown): v is PresenceMode {
  return typeof v === "string" && (PRESENCE_MODES as readonly string[]).includes(v);
}
function readMode(v: unknown): unknown {
  return v === "character" ? "orb" : v;
}
function isCharacter(v: unknown): v is CharacterId {
  return typeof v === "string" && (CHARACTER_IDS as readonly string[]).includes(v);
}

export function parsePresencePref(raw: unknown): PresencePref {
  if (raw === null || typeof raw !== "object") return DEFAULT_PRESENCE;
  const r = raw as { mode?: unknown; character?: unknown };
  const mode = readMode(r.mode);
  return {
    mode: isMode(mode) ? mode : DEFAULT_PRESENCE.mode,
    character: isCharacter(r.character) ? r.character : DEFAULT_PRESENCE.character,
  };
}

export function parsePresencePrefStrict(raw: unknown): PresencePref | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const r = raw as { mode?: unknown; character?: unknown };
  const mode = readMode(r.mode);
  return isMode(mode) && isCharacter(r.character) ? { mode, character: r.character } : undefined;
}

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

export function isOnboarded(store: KeyValueStore): boolean {
  return store.getItem(FIRST_RUN_KEY) === "1";
}

export function markOnboarded(store: KeyValueStore): void {
  store.setItem(FIRST_RUN_KEY, "1");
}

export function wasMemoryAsked(store: KeyValueStore): boolean {
  return store.getItem(MEMORY_ASKED_KEY) === "1";
}

export function markMemoryAsked(store: KeyValueStore): void {
  store.setItem(MEMORY_ASKED_KEY, "1");
}
