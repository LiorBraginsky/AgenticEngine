/**
 * Presence state machine (ADR-0023 §2: the host renders presence from engine state).
 *
 * DOM-free and clock-injected so it is testable without timers. The overlay feeds it
 * host-side events (summon, session start, content shown, voice start/stop, ...) and
 * renders whatever `presenceView()` returns.
 *
 * Long work is BUSY, never an error: after BUSY_AFTER_MS of thinking the view switches
 * to "working" with an elapsed clock. Only an explicit `failed` event shows an error,
 * and that is a status card, not a presence state.
 */

export type PresenceState =
  | "idle"        // nothing happening (orb breathes slowly)
  | "listening"   // mic open / user typing in the panel
  | "thinking"    // request sent, no answer yet
  | "working"     // same as thinking, but it has taken a while: show busy + elapsed
  | "speaking"    // the Engine is talking (voice)
  | "attention";  // has-something-for-you (ADR-0023 has-something-for-you)

export type PresenceEvent =
  | { type: "listen-start" }
  | { type: "listen-stop" }
  | { type: "request-sent" }
  | { type: "content-shown" }
  | { type: "speak-start" }
  | { type: "speak-end" }
  | { type: "attention" }
  | { type: "settled" };    // turn over (answer dismissed, cancelled, failed, ...)

/** Raw state: the last state set by an event and when it was entered. */
export interface PresenceModel {
  readonly state: Exclude<PresenceState, "working">;
  readonly since: number; // ms timestamp from the injected clock
}

/** After this much thinking the presence shows "working" with a clock. */
export const BUSY_AFTER_MS = 6_000;

export function initialPresence(now: number): PresenceModel {
  return { state: "idle", since: now };
}

export function reducePresence(model: PresenceModel, event: PresenceEvent, now: number): PresenceModel {
  const to = (state: PresenceModel["state"]): PresenceModel =>
    state === model.state ? model : { state, since: now };
  switch (event.type) {
    case "listen-start":
      return to("listening");
    case "listen-stop":
      // Stopping the mic without a request returns to idle; a request moves on to thinking.
      return model.state === "listening" ? to("idle") : model;
    case "request-sent":
      // A new request restarts the clock even if we were already thinking.
      return { state: "thinking", since: now };
    case "content-shown":
      // A shown answer ends the wait. Voice (speak-start) takes it to speaking.
      return model.state === "speaking" ? model : to("idle");
    case "speak-start":
      return to("speaking");
    case "speak-end":
      return model.state === "speaking" ? to("idle") : model;
    case "attention":
      // Never interrupt an active turn with the attention cue.
      return model.state === "idle" ? to("attention") : model;
    case "settled":
      return to("idle");
  }
}

export interface PresenceView {
  readonly state: PresenceState;
  /** Short human label; empty for idle. */
  readonly label: string;
  /** Elapsed ms in the current state (shown for working). */
  readonly elapsedMs: number;
}

/** m:ss, for the working clock. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function presenceView(model: PresenceModel, now: number): PresenceView {
  const elapsedMs = Math.max(0, now - model.since);
  if (model.state === "thinking" && elapsedMs >= BUSY_AFTER_MS) {
    return { state: "working", label: `Still working · ${formatElapsed(elapsedMs)}`, elapsedMs };
  }
  const labels: Record<PresenceModel["state"], string> = {
    idle: "",
    listening: "Listening…",
    thinking: "Thinking…",
    speaking: "",
    attention: "I have something for you",
  };
  return { state: model.state, label: labels[model.state], elapsedMs };
}

/**
 * Whether the widget's presence strip is shown. While waiting (loader) it is the card;
 * otherwise only when the Engine is doing something (an idle strip over an answer is noise).
 * Voice-only shows nothing but a text label (ADR-0023 §1).
 */
export function presenceStripVisible(view: PresenceView, voiceOnly: boolean, waiting: boolean): boolean {
  const active = waiting || view.state !== "idle";
  return active && !(voiceOnly && view.label === "");
}
