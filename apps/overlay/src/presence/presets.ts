/**
 * Presence presets (ADR-0023 §1, §3). A preset is a visual skin plus a tone note.
 * It never changes capabilities, memory or permissions.
 *
 * `voice` is left unset on purpose: the voice thread/settings pick the actual voice;
 * this is only the preset's suggestion once voices exist.
 */

export type PresenceMode = "character" | "orb" | "voice-only";
export const PRESENCE_MODES: readonly PresenceMode[] = ["orb", "character", "voice-only"];

export type CharacterId = "ember" | "bit";
export const CHARACTER_IDS: readonly CharacterId[] = ["ember", "bit"];

export interface CharacterPreset {
  readonly id: CharacterId;
  readonly name: string;
  /** One line shown in onboarding/settings. */
  readonly blurb: string;
  /** Tone-only style note for the brain (ADR-0023 §3). Not wired to the prompt yet. */
  readonly personaNote: string;
}

export const CHARACTERS: Readonly<Record<CharacterId, CharacterPreset>> = {
  ember: {
    id: "ember",
    name: "Ember",
    blurb: "A warm little spark. Calm, encouraging.",
    personaNote: "Warm, calm and encouraging. Short sentences.",
  },
  bit: {
    id: "bit",
    name: "Bit",
    blurb: "A tiny desk robot. Precise, a bit dry.",
    personaNote: "Precise and to the point, with a dry sense of humour.",
  },
};

export const MODE_LABELS: Readonly<Record<PresenceMode, { name: string; blurb: string }>> = {
  orb: { name: "Orb", blurb: "A minimal glowing orb." },
  character: { name: "Character", blurb: "A small character that reacts." },
  "voice-only": { name: "Voice only", blurb: "Nothing on screen, just the voice and answers." },
};
