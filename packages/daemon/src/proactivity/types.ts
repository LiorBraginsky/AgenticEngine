/**
 * Speak first, with permission (ADR-0022 §1-4, spec proactivity-speak-first).
 *
 * The seam other parts of the daemon use to reach the user without being asked. A trigger source
 * (the rituals scheduler, reminders, handoffs) calls `ProactivityPort.offer`; this module alone
 * decides whether that becomes one spoken sentence, a silent card, or nothing. Callers never
 * call voiceHub.announce for proactive output themselves.
 */

/** ADR-0022 §2: the only things that may start a conversation. */
export const TRIGGER_KINDS = ["ritual", "reminder", "handoff"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export interface ArmedTrigger {
  kind: TriggerKind;
  /** This occurrence (a ritual run, a commitment). */
  id: string;
  /** Shown on the card and in "why did you speak?" (the ritual's or reminder's name). */
  label: string;
  /**
   * What "never for this" and the two-ignored-cues downgrade remember. Default: `id`. A repeating
   * ritual passes the ritual's id here, so muting it sticks across runs.
   */
  muteKey?: string;
}

/** Optional button on the card; passed through to the overlay unchanged. */
export type ProactiveAction = { kind: "start_ritual"; runId: string } | { kind: "open_commitments" };

export interface ProactiveOffer {
  trigger: ArmedTrigger;
  /** One sentence that delivers a result, never small talk (ADR-0022 §4). Cut to one sentence, ≤ 200 chars. */
  text: string;
  action?: ProactiveAction;
}

export interface Delivery {
  /** spoken: said aloud (and shown); card: shown silently; dropped: nothing shown (bad offer, stopping). */
  delivered: "spoken" | "card" | "dropped";
  /** Short machine-readable reason: "allowed" or the first block (e.g. "focus_unknown", "quiet_hours"). */
  reason: string;
}

export interface ProactivityPort {
  offer(offer: ProactiveOffer): Promise<Delivery>;
}
