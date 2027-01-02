import { CHARACTERS, DRAWN_CHARACTERS, type DrawnCharacter } from "./characters.js";

export type PresenceMode = "orb" | "voice-only";
export const PRESENCE_MODES: readonly PresenceMode[] = ["orb", "voice-only"];

export type CharacterId = "ember" | "bit" | DrawnCharacter;
export const CHARACTER_IDS: readonly CharacterId[] = ["ember", "bit", ...DRAWN_CHARACTERS];

export type LookId = PresenceMode | DrawnCharacter;

interface Look {
  readonly id: LookId;
  readonly name: string;
  readonly says: string;
}

export const LOOKS: readonly Look[] = [
  { id: "orb", name: "Orb", says: "I float on your screen. Drag me anywhere." },
  ...DRAWN_CHARACTERS.map((id) => ({ id, name: CHARACTERS[id].name, says: CHARACTERS[id].says })),
  { id: "voice-only", name: "Voice only", says: "A small panel with your words and my answers." },
];

export const nameOfLook = (look: LookId): string => LOOKS.find(({ id }) => id === look)?.name ?? "";

interface Choice {
  readonly mode: PresenceMode;
  readonly character: CharacterId;
}

const isDrawn = (id: string): id is DrawnCharacter => Object.hasOwn(CHARACTERS, id);

export function lookOf({ mode, character }: Choice): LookId {
  if (mode === "voice-only") return mode;
  return isDrawn(character) ? character : "orb";
}

export function withLook(now: Choice, look: LookId): Choice {
  if (look === "voice-only") return { ...now, mode: look };
  if (look !== "orb") return { mode: "orb", character: look };
  return { mode: "orb", character: isDrawn(now.character) ? "ember" : now.character };
}
