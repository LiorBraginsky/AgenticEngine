export type PresenceMode = "orb" | "voice-only";
export const PRESENCE_MODES: readonly PresenceMode[] = ["orb", "voice-only"];

export type CharacterId = "ember" | "bit";
export const CHARACTER_IDS: readonly CharacterId[] = ["ember", "bit"];

export const MODE_LABELS: Readonly<Record<PresenceMode, { name: string; blurb: string }>> = {
  orb: { name: "Orb", blurb: "A minimal glowing orb." },
  "voice-only": { name: "Voice only", blurb: "Nothing on screen, just the voice and answers." },
};
