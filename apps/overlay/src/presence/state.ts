export type PresenceState =
  | "idle"
  | "listening"
  | "thinking"
  | "working"
  | "speaking"
  | "attention";

export type PresenceEvent =
  | { type: "listen-start" }
  | { type: "listen-stop" }
  | { type: "request-sent" }
  | { type: "content-shown" }
  | { type: "speak-start" }
  | { type: "speak-end" }
  | { type: "attention" }
  | { type: "settled" };

const VOICE_EVENTS: ReadonlySet<PresenceEvent["type"]> = new Set(["listen-start", "listen-stop", "speak-start", "speak-end"]);
export const isVoiceEvent = (event: PresenceEvent): boolean => VOICE_EVENTS.has(event.type);

export interface PresenceModel {
  readonly state: Exclude<PresenceState, "working">;
  readonly since: number;
}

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
      return model.state === "listening" ? to("idle") : model;
    case "request-sent":
      return { state: "thinking", since: now };
    case "content-shown":
      return model.state === "speaking" ? model : to("idle");
    case "speak-start":
      return to("speaking");
    case "speak-end":
      return model.state === "speaking" ? to("idle") : model;
    case "attention":
      return model.state === "idle" ? to("attention") : model;
    case "settled":
      return to("idle");
  }
}

export interface PresenceView {
  readonly state: PresenceState;
  readonly label: string;
  readonly elapsedMs: number;
}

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

export function presenceStripVisible(view: PresenceView, waiting: boolean): boolean {
  return waiting && view.label !== "";
}
