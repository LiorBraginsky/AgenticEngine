/**
 * Speak first, with permission (ADR-0022 §1-4, spec proactivity-speak-first).
 *
 * The seam other parts of the daemon use to reach the user without being asked. A trigger source
 * (the rituals scheduler, reminders, handoffs) calls `ProactivityPort.offer`; this module alone
 * decides whether that becomes one spoken sentence, a silent card, or nothing. Callers never
 * call voiceHub.announce for proactive output themselves.
 */
import { z } from "zod";

/** ADR-0022 §2: the only things that may start a conversation. */
export const TRIGGER_KINDS = ["ritual", "reminder", "handoff"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

/** Optional button on the card; passed through to the overlay unchanged. */
export const ProactiveActionSchema = z.union([
  z.object({ kind: z.literal("start_ritual"), runId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("open_commitments") }),
]);
export type ProactiveAction = z.infer<typeof ProactiveActionSchema>;

const LABEL_MAX = 120;
/** At most LABEL_MAX UTF-16 units (the settings cap), cut between graphemes so no emoji or flag is split. */
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function cutLabel(s: string): string {
  if (s.length <= LABEL_MAX) return s;
  let out = "";
  for (const { segment } of graphemes.segment(s)) {
    if (out.length + segment.length > LABEL_MAX - 1) break;
    out += segment;
  }
  // One huge cluster (a letter with hundreds of combining marks): keep its code points instead.
  if (out === "") for (const cp of s) {
    if (out.length + cp.length > LABEL_MAX - 1) break;
    out += cp;
  }
  return `${out}…`;
}

/** What a trigger source offers. Parsed with this schema inside offer() (callers may be untrusted: POST /proactive/offer). */
export const ProactiveOfferSchema = z.object({
  trigger: z.object({
    kind: z.enum(TRIGGER_KINDS),
    /** This occurrence (a ritual run, a commitment). */
    id: z.string().min(1).max(180),
    /**
     * Shown on the card and in "why did you speak?" (the ritual's or reminder's name; a
     * reminder's whole text). Cut to 120 UTF-16 units, the length settings keep for "Never".
     */
    label: z.string().max(1000).transform(cutLabel),
    /**
     * What "never for this" and the two-ignored-cues downgrade remember. Default: `id`. A
     * repeating ritual passes the ritual's id here, so muting it sticks across runs.
     */
    // ≤ 180 so "<kind>:<key>" fits settings' silenced key (≤ 200).
    muteKey: z.string().min(1).max(180).optional(),
  }),
  /** One sentence that delivers a result, never small talk (ADR-0022 §4). Cut to one sentence, ≤ 200 chars. */
  text: z.string().max(4000),
  action: ProactiveActionSchema.optional(),
});
export type ProactiveOffer = z.infer<typeof ProactiveOfferSchema>;
export type ArmedTrigger = ProactiveOffer["trigger"];

export interface Delivery {
  /**
   * spoken: said aloud (and shown); card: shown silently; dropped: nothing shown (bad offer,
   * stopping); queued: the card is out and the sentence may follow once it is on screen (the
   * daemon's own port answers at once, so a trigger source never waits on the overlay).
   */
  delivered: "spoken" | "card" | "dropped" | "queued";
  /** Short machine-readable reason: "allowed" or the first block (e.g. "focus_unknown", "quiet_hours"). */
  reason: string;
}

export interface ProactivityPort {
  offer(offer: ProactiveOffer): Promise<Delivery>;
}
