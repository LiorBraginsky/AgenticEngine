export const NOTE_EVENTS = [
  "mic-opened",
  "mic-unavailable",
  "onboarding-done-talk",
  "onboarding-done-type",
  "onboarding-picks-not-saved",
  "background-failed",
] as const;
export type NoteEvent = (typeof NOTE_EVENTS)[number];

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export function noteEvent(invoke: Invoke, name: NoteEvent): void {
  try {
    invoke("note_event", { name }).catch(() => {});
  } catch {
  }
}

export function notingCapture<C extends { start(onFrame: (frame: Int16Array) => void, onOtherMic?: () => void): Promise<void>; stop(): void }>(
  capture: C,
  note: (name: "mic-opened" | "mic-unavailable") => void,
): { start: C["start"]; stop: C["stop"] } {
  return {
    start: (onFrame, onOtherMic) =>
      capture.start(onFrame, onOtherMic).then(
        () => note("mic-opened"),
        (err: unknown) => {
          note("mic-unavailable");
          throw err;
        },
      ),
    stop: () => capture.stop(),
  };
}
