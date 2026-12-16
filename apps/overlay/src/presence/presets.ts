/**
 * Presence presets (ADR-0023 §1, §3). A preset is a visual skin plus a tone note.
 * It never changes capabilities, memory or permissions.
 *
 * `voice` is left unset on purpose: the voice thread/settings pick the actual voice;
 * this is only the preset's suggestion once voices exist.
 */

/**
 * Characters (Ember, Bit) were removed on 2026-12-11 (owner: not good enough; avatars wait for
 * a better generator). A stored or Engine-sent "character" mode is read as the orb (prefs.ts).
 */
export type PresenceMode = "orb" | "voice-only";
export const PRESENCE_MODES: readonly PresenceMode[] = ["orb", "voice-only"];

/** Still on the wire (the Engine's settings keep a character field); never drawn. */
export type CharacterId = "ember" | "bit";
export const CHARACTER_IDS: readonly CharacterId[] = ["ember", "bit"];

export const MODE_LABELS: Readonly<Record<PresenceMode, { name: string; blurb: string }>> = {
  orb: { name: "Orb", blurb: "A minimal glowing orb." },
  "voice-only": { name: "Voice only", blurb: "Nothing on screen, just the voice and answers." },
};
